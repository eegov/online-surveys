package io.github.eegov.surveys.statistics;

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
import tools.jackson.databind.json.JsonMapper;

@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SurveyResultsControllerIT {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    private static final String RESULTS = "/api/surveys/10/results";

    @BeforeEach
    void clearData() {
        jdbcTemplate.update("delete from users");
    }

    private Browser prepareSurvey() throws Exception {
        Browser author = loggedIn("author@example.com");
        jdbcTemplate.update("""
                insert into survey(id, author_id, title, status)
                select 10, id, 'Обед', 'CLOSED' from users where email = 'author@example.com'
                """);
        jdbcTemplate.update("""
                insert into question(id, survey_id, position, type, text, allow_other) values
                (3, 10, 1, 'SINGLE_CHOICE', 'Напиток', false),
                (2, 10, 2, 'MULTIPLE_CHOICE', 'Еда', true),
                (1, 10, 3, 'TEXT', 'Комментарий', false)
                """);
        jdbcTemplate.update("""
                insert into answer_option(id, question_id, position, text) values
                (4, 3, 1, 'Чай'), (5, 2, 1, 'Рис')
                """);
        jdbcTemplate.update("""
                insert into submission(id, survey_id, respondent_key, is_test) values
                (11, 10, 'first', false), (12, 10, 'second', false), (13, 10, 'test', true)
                """);
        jdbcTemplate.update("""
                insert into answer(submission_id, question_id, option_id, text_value) values
                (11, 3, 4, null), (11, 2, 5, null), (11, 2, null, 'Суп'), (12, 2, 5, null),
                (11, 1, null, 'Хорошо'), (13, 3, 4, null), (13, 2, null, 'Тест'), (13, 1, null, 'Тест')
                """);
        return author;
    }

    @Test
    void authorGetsPrivateResultsWithoutTestSubmissions() throws Exception {
        Browser owner = prepareSurvey();
        HttpResponse<String> response = owner.results(RESULTS, owner.currentId());

        assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(response.headers().firstValue("Cache-Control")).hasValueSatisfying(
                value -> assertThat(value).contains("private", "no-store"));
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                value -> assertThat(value).startsWith("application/json"));
        assertThat(jsonMapper.readTree(response.body())).isEqualTo(jsonMapper.readTree("""
                {
                  "title":"Обед", "completedCount":2,
                  "reach":{"uniqueRespondents":2, "averagePerRespondent":1.00, "repeatPercentage":0.00,
                           "respondentsEstimated":true},
                  "questions":[
                    {"id":3, "text":"Напиток", "type":"SINGLE_CHOICE", "percentageBase":"SUBMISSIONS",
                     "distribution":[
                       {"text":"Чай", "count":1, "percentage":50.00, "kind":"OPTION", "optionId":4},
                       {"text":"Без ответа", "count":1, "percentage":50.00, "kind":"SKIPPED", "optionId":null}
                     ], "otherAnswers":[]},
                    {"id":2, "text":"Еда", "type":"MULTIPLE_CHOICE", "percentageBase":"ANSWERS",
                     "distribution":[
                       {"text":"Рис", "count":2, "percentage":66.67, "kind":"OPTION", "optionId":5},
                       {"text":"Другое", "count":1, "percentage":33.33, "kind":"OTHER", "optionId":null}
                     ], "otherAnswers":["Суп"]},
                    {"id":1, "text":"Комментарий", "type":"TEXT", "answers":["Хорошо"]}
                  ]
                }
                """));
        assertThat(response.body()).doesNotContain("first", "second", "\"test\"");
    }

    @Test
    void guestCannotReadResults() throws Exception {
        prepareSurvey();
        assertError(new Browser().get(RESULTS), HttpStatus.UNAUTHORIZED);
    }

    @Test
    void foreignAndMissingSurveysReturnTheSameError() throws Exception {
        prepareSurvey();
        Browser other = loggedIn("other@example.com");
        String id = other.currentId();
        assertError(other.results(RESULTS, id), HttpStatus.NOT_FOUND);
        assertError(other.results("/api/surveys/11/results", id), HttpStatus.NOT_FOUND);
        assertError(other.results("/api/surveys/bad/results", id), HttpStatus.BAD_REQUEST);
    }

    @Test
    void resultsBetweenTwoChecksOfAnotherAccountAreRejected() throws Exception {
        Browser owner = prepareSurvey();
        Browser visitor = loggedIn("visitor@example.com");
        String initial = visitor.currentId();
        HttpResponse<String> reply = owner.results(RESULTS, initial);
        assertThat(visitor.currentId()).isEqualTo(initial);

        assertChanged(reply);
        assertThat(owner.results(RESULTS, owner.currentId()).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertError(visitor.results(RESULTS, initial), HttpStatus.NOT_FOUND);
    }

    @Test
    void expectedAccountMustBeOnePositiveDecimalLong() throws Exception {
        Browser owner = prepareSurvey();
        String id = owner.currentId();
        assertError(owner.results(RESULTS), HttpStatus.BAD_REQUEST);
        for (String invalid : List.of("", "0", "0" + id, "+" + id, "-1", "1.0", "null", id + "," + id,
                "9223372036854775808")) {
            assertError(owner.results(RESULTS, invalid), HttpStatus.BAD_REQUEST);
        }
        assertError(owner.results(RESULTS, id, id), HttpStatus.BAD_REQUEST);
        assertError(owner.results(RESULTS, id, "42"), HttpStatus.BAD_REQUEST);
    }

    @Test
    void adjacentLongIdsAreComparedExactly() throws Exception {
        Browser owner = loggedIn("large@example.com", Long.MAX_VALUE);
        Browser visitor = loggedIn("adjacent@example.com", Long.MAX_VALUE - 1);
        jdbcTemplate.update("insert into survey(id, author_id, title) values (10, ?, 'Обед')", Long.MAX_VALUE);
        String id = Long.toString(Long.MAX_VALUE);
        String adjacent = Long.toString(Long.MAX_VALUE - 1);

        assertThat(owner.results(RESULTS, id).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertChanged(owner.results(RESULTS, adjacent));
        assertChanged(visitor.results(RESULTS, id));
        assertError(visitor.results(RESULTS, adjacent), HttpStatus.NOT_FOUND);
    }

    private void assertChanged(HttpResponse<String> response) {
        assertThat(response.statusCode()).isEqualTo(HttpStatus.CONFLICT.value());
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                value -> assertThat(value).startsWith("application/json"));
        assertThat(jsonMapper.readTree(response.body())).isEqualTo(jsonMapper.readTree("""
                {"code":"SESSION_CHANGED","message":"Аккаунт изменился"}
                """));
    }

    private void assertError(HttpResponse<String> response, HttpStatus status) {
        assertThat(response.statusCode()).isEqualTo(status.value());
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                value -> assertThat(value).startsWith("application/json"));
        assertThat(jsonMapper.readTree(response.body()))
                .isEqualTo(jsonMapper.valueToTree(ErrorResponse.forStatus(status)));
    }

    private Browser loggedIn(String email) throws Exception {
        return loggedIn(email, null);
    }

    private Browser loggedIn(String email, Long id) throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        String credentials = jsonMapper.writeValueAsString(
                Map.of("email", email, "password", "secret-password"));
        assertThat(browser.post("/api/auth/register", credentials).statusCode()).isEqualTo(HttpStatus.CREATED.value());
        if (id != null) {
            jdbcTemplate.update("update users set id = ? where email = ?", id, email);
        }
        assertThat(browser.post("/api/auth/login", credentials).statusCode()).isEqualTo(HttpStatus.OK.value());
        return browser;
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** HTTP-клиент с хранилищем cookie, который отправляет CSRF-токен из cookie в заголовке, как клиент. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        void fetchCsrfToken() throws IOException, InterruptedException {
            assertThat(get("/api/auth/csrf").statusCode()).isEqualTo(HttpStatus.NO_CONTENT.value());
        }

        HttpResponse<String> get(String path) throws IOException, InterruptedException {
            return send(HttpRequest.newBuilder(uri(path)).GET());
        }

        String currentId() throws IOException, InterruptedException {
            HttpResponse<String> response = get("/api/auth/me");
            assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value());
            return jsonMapper.readTree(response.body()).get("id").asString();
        }

        HttpResponse<String> results(String path, String... ids) throws IOException, InterruptedException {
            HttpRequest.Builder request = HttpRequest.newBuilder(uri(path)).GET();
            for (String id : ids) {
                request.header("X-Expected-User-Id", id);
            }
            return send(request);
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            return send(HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .header("X-XSRF-TOKEN", cookie("XSRF-TOKEN"))
                    .POST(HttpRequest.BodyPublishers.ofString(json)));
        }

        String cookie(String name) {
            return cookies.getCookieStore().get(uri("/")).stream()
                    .filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst().orElseThrow();
        }

        HttpResponse<String> send(HttpRequest.Builder request) throws IOException, InterruptedException {
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }
}
