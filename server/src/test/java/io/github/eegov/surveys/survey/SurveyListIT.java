package io.github.eegov.surveys.survey;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.common.ErrorResponse;
import java.io.IOException;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Список опросов автора через настоящую цепочку фильтров и сессию: два автора, гость, опросы в разных
 * состояниях, обычные и тестовые прохождения. Данные вставляются в базу напрямую: операций создания опросов
 * и прохождений в этой задаче нет.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SurveyListIT {

    private static final String PASSWORD = "secret-password";
    private static final Instant MONDAY = Instant.parse("2026-12-14T09:00:00Z");
    private static final Instant TUESDAY = Instant.parse("2026-12-15T09:00:00Z");
    /** Обычные прохождения опубликованного опроса первого автора от анонимных респондентов. */
    private static final int ANONYMOUS_SUBMISSIONS = 3;
    /** Прохождения опроса второго автора. */
    private static final int FOREIGN_SUBMISSIONS = 4;

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void deleteUsers() {
        // Опросы и прохождения удаляются каскадом вместе с авторами.
        jdbcTemplate.update("delete from users");
    }

    @Test
    void guestIsUnauthorized() throws Exception {
        HttpResponse<String> response = new Browser().get("/api/surveys");

        assertThat(response.statusCode()).isEqualTo(HttpStatus.UNAUTHORIZED.value());
        assertThat(jsonMapper.readTree(response.body()).get("code").asString()).isEqualTo("UNAUTHORIZED");
    }

    @Test
    void authorWithoutSurveysGetsEmptyList() throws Exception {
        Browser author = loggedIn("empty@example.com");

        HttpResponse<String> response = author.get("/api/surveys");

        assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(jsonMapper.readTree(response.body()).isArray()).isTrue();
        assertThat(jsonMapper.readTree(response.body()).size()).isZero();
    }

    @Test
    void eachAuthorSeesOnlyOwnSurveysWithCompletedSubmissionsWithoutTestOnes() throws Exception {
        Browser first = loggedIn("first@example.com");
        Browser second = loggedIn("second@example.com");
        long firstId = userId("first@example.com");
        long secondId = userId("second@example.com");

        long draft = survey(firstId, "Черновик без прохождений", "DRAFT", MONDAY);
        long published = survey(firstId, "Опубликованный", "PUBLISHED", TUESDAY);
        long closed = survey(firstId, "Закрытый только с тестовыми", "CLOSED", TUESDAY);
        submissions(published, ANONYMOUS_SUBMISSIONS, false);
        submissions(published, 2, true);
        submissions(closed, 2, true);
        long foreign = survey(secondId, "Опрос второго автора", "PUBLISHED", TUESDAY);
        submissions(foreign, FOREIGN_SUBMISSIONS, false);
        // Второй автор проходит опрос первого: прохождение считается у опроса, а не у респондента.
        jdbcTemplate.update("insert into submission (survey_id, respondent_key, user_id) values (?, ?, ?)",
                published, "user:" + secondId, secondId);

        // Новые сначала; при одинаковом времени создания позже созданный (больший id) раньше.
        assertThat(list(first)).containsExactly(
                new Row(closed, "Закрытый только с тестовыми", "CLOSED", 0),
                new Row(published, "Опубликованный", "PUBLISHED", ANONYMOUS_SUBMISSIONS + 1),
                new Row(draft, "Черновик без прохождений", "DRAFT", 0));
        assertThat(list(second))
                .containsExactly(new Row(foreign, "Опрос второго автора", "PUBLISHED", FOREIGN_SUBMISSIONS));
    }

    @Test
    void responseContainsOnlySummaryFieldsWithNumericId() throws Exception {
        Browser author = loggedIn("author@example.com");
        long id = survey(userId("author@example.com"), "Опрос", "DRAFT", MONDAY);

        JsonNode row = jsonMapper.readTree(author.get("/api/surveys").body()).get(0);

        List<String> fields = new ArrayList<>(row.propertyNames());
        assertThat(fields).containsExactlyInAnyOrder("id", "title", "status", "completedCount");
        assertThat(row.get("id").isIntegralNumber()).isTrue();
        assertThat(row.get("id").asLong()).isEqualTo(id);
        assertThat(row.get("completedCount").isIntegralNumber()).isTrue();
    }

    @Test
    void listIsUnavailableAfterLogout() throws Exception {
        Browser author = loggedIn("author@example.com");
        survey(userId("author@example.com"), "Опрос", "DRAFT", MONDAY);
        assertThat(author.get("/api/surveys").statusCode()).isEqualTo(HttpStatus.OK.value());

        assertThat(author.post("/api/auth/logout", "").statusCode()).isEqualTo(HttpStatus.NO_CONTENT.value());

        assertThat(author.get("/api/surveys").statusCode()).isEqualTo(HttpStatus.UNAUTHORIZED.value());
    }

    @Test
    void expectedUserCannotSelectAnotherAuthorsList() throws Exception {
        Browser first = loggedIn("first@example.com");
        Browser second = loggedIn("second@example.com");
        long firstId = userId("first@example.com");
        survey(firstId, "Первый", "DRAFT", MONDAY);
        survey(userId("second@example.com"), "Второй", "DRAFT", MONDAY);
        HttpRequest request = HttpRequest.newBuilder(uri("/api/surveys"))
                .header("X-Expected-User-Id", Long.toString(firstId)).GET().build();

        HttpResponse<String> own = first.client.send(request, HttpResponse.BodyHandlers.ofString());
        assertThat(own.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(own.body()).contains("Первый").doesNotContain("Второй");

        HttpResponse<String> changed = second.client.send(request, HttpResponse.BodyHandlers.ofString());
        assertThat(changed.statusCode()).isEqualTo(HttpStatus.CONFLICT.value());
        assertThat(changed.headers().firstValue("Content-Type").orElseThrow()).startsWith("application/json");
        assertThat(jsonMapper.readValue(changed.body(), ErrorResponse.class))
                .isEqualTo(new ErrorResponse("SESSION_CHANGED", "Аккаунт изменился"));
        assertThat(changed.body()).doesNotContain("Первый", "Второй");
    }

    @Test
    void largeSurveyIdIsSentAsAnExactJsonNumber() throws Exception {
        Browser author = loggedIn("large@example.com");
        jdbcTemplate.update("insert into survey (id, author_id, title, status) "
                + "overriding system value values (9007199254740993, ?, 'Large', 'DRAFT')",
                userId("large@example.com"));

        HttpResponse<String> response = author.get("/api/surveys");
        assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(response.body()).contains("\"id\":9007199254740993");
    }

    @Test
    void adjacentLongAuthorsKeepExactIdsAcrossSessionChange() throws Exception {
        String first = "large-first@example.com";
        String second = "large-second@example.com";
        Browser a = loggedInWithId(first, "9007199254740993");
        Browser b = loggedInWithId(second, "9007199254740992");
        survey(userId(second), "Чужой", "DRAFT", MONDAY);

        HttpResponse<String> me = a.get("/api/auth/me");
        assertThat(me.body()).contains("\"id\":9007199254740993");
        assertThat(me.headers().firstValue("X-User-Id")).contains("9007199254740993");
        assertThat(b.get("/api/auth/me").headers().firstValue("X-User-Id")).contains("9007199254740992");
        HttpRequest request = HttpRequest.newBuilder(uri("/api/surveys"))
                .header("X-Expected-User-Id", me.headers().firstValue("X-User-Id").orElseThrow()).GET().build();
        assertThat(a.client.send(request, HttpResponse.BodyHandlers.ofString()).body()).isEqualTo("[]");
        HttpResponse<String> changed = b.client.send(request, HttpResponse.BodyHandlers.ofString());
        assertThat(changed.statusCode()).isEqualTo(HttpStatus.CONFLICT.value());
        assertThat(changed.body()).doesNotContain("Чужой");
    }

    private List<Row> list(Browser browser) throws Exception {
        HttpResponse<String> response = browser.get("/api/surveys");
        assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                type -> assertThat(type).startsWith("application/json"));
        return List.of(jsonMapper.readValue(response.body(), Row[].class));
    }

    private long survey(long authorId, String title, String status, Instant createdAt) {
        return jdbcTemplate.queryForObject(
                "insert into survey (author_id, title, status, created_at) values (?, ?, ?, ?) returning id",
                Long.class, authorId, title, status, Timestamp.from(createdAt));
    }

    private void submissions(long surveyId, int count, boolean test) {
        for (int i = 0; i < count; i++) {
            jdbcTemplate.update("insert into submission (survey_id, respondent_key, is_test) values (?, ?, ?)",
                    surveyId, "browser-" + surveyId + "-" + test + "-" + i, test);
        }
    }

    private long userId(String login) {
        return jdbcTemplate.queryForObject("select id from users where login = ?", Long.class, login);
    }

    private Browser loggedIn(String login) throws Exception {
        return loggedInWithId(login, null);
    }

    private Browser loggedInWithId(String login, String id) throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        String credentials = jsonMapper.writeValueAsString(Map.of("login", login, "password", PASSWORD));
        assertThat(browser.post("/api/auth/register", credentials).statusCode()).isEqualTo(HttpStatus.CREATED.value());
        if (id != null) {
            jdbcTemplate.update("update users set id = ? where login = ?", Long.valueOf(id), login);
        }
        assertThat(browser.post("/api/auth/login", credentials).statusCode()).isEqualTo(HttpStatus.OK.value());
        return browser;
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** Строка списка в том виде, в каком её читает клиент. */
    record Row(long id, String title, String status, long completedCount) {
    }

    /** HTTP-клиент с хранилищем cookie, который отправляет CSRF-токен из cookie в заголовке, как клиент. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        void fetchCsrfToken() throws IOException, InterruptedException {
            assertThat(get("/api/auth/csrf").statusCode()).isEqualTo(HttpStatus.NO_CONTENT.value());
        }

        HttpResponse<String> get(String path) throws IOException, InterruptedException {
            return client.send(HttpRequest.newBuilder(uri(path)).GET().build(), HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            HttpRequest request = HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .header("X-XSRF-TOKEN", cookie("XSRF-TOKEN"))
                    .POST(HttpRequest.BodyPublishers.ofString(json))
                    .build();
            return client.send(request, HttpResponse.BodyHandlers.ofString());
        }

        private String cookie(String name) {
            return cookies.getCookieStore().get(uri("/")).stream()
                    .filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst().orElseThrow();
        }
    }
}
