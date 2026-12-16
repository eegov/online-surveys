package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.submission.SubmissionAccess.Respondent;
import io.github.eegov.surveys.submission.SubmissionAttempts.OpenedForm;
import io.github.eegov.surveys.survey.Survey;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.security.web.csrf.CookieCsrfTokenRepository;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Формы в настоящих HTTP-сессиях: Tomcat, Spring Security, вход со сменой идентификатора сессии и выход.
 * Маршрут {@code /api/test-attempts} есть только в этом тесте: HTTP-слой прохождения и политика доступа
 * (ONL-19, ONL-32, ONL-33) в задачу не входят. Респондент маршрута: вошедший пользователь или метка браузера
 * из заголовка.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import({SubmissionSessionIT.Routes.class, SubmissionSessionIT.AttemptController.class})
class SubmissionSessionIT {

    private static final String PASSWORD = "secret-password";
    private static final String BASE = "/api/test-attempts/";

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private JdbcTemplate jdbc;

    private long survey;
    private long question;
    private long yes;

    @BeforeEach
    void prepareForm() {
        jdbc.update("delete from users");
        long author = insert("insert into users (login, password_hash) values (?, 'hash')",
                UUID.randomUUID() + "@test");
        survey = insert("insert into survey (author_id, title, status) values (?, 'Опрос', 'PUBLISHED')", author);
        question = insert("""
                insert into question (survey_id, position, type, text, required)
                values (?, 1, 'SINGLE_CHOICE', 'Согласны?', true)
                """, survey);
        yes = insert("insert into answer_option (question_id, position, text) values (?, 1, 'Да')", question);
    }

    @Test
    void clientGetsOnlyFormAndKeyAndTabsAreIndependent() throws Exception {
        Browser browser = new Browser("browser-1");
        HttpResponse<String> opened = browser.post(BASE + survey, "");

        assertThat(opened.statusCode()).isEqualTo(HttpStatus.OK.value());
        JsonNode body = jsonMapper.readTree(opened.body());
        assertThat(new ArrayList<>(body.propertyNames())).containsExactlyInAnyOrder("key", "form");
        assertThat(body.get("form").get("id").asLong()).isEqualTo(survey);
        String first = body.get("key").asString();
        String second = browser.open(survey);

        assertThat(browser.submit(survey, first).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(browser.submit(survey, second).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(browser.submit(survey, first).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(count()).isEqualTo(2);
    }

    @Test
    void keyOfAnotherSessionIsUnknown() throws Exception {
        Browser owner = new Browser("browser-1");
        Browser stranger = new Browser("browser-1");
        String key = owner.open(survey);

        assertThat(stranger.submit(survey, key).statusCode()).isEqualTo(HttpStatus.NOT_FOUND.value());
        assertThat(count()).isZero();
        assertThat(owner.submit(survey, key).statusCode()).isEqualTo(HttpStatus.OK.value());
        HttpResponse<String> afterAcceptance = stranger.submit(survey, key);
        assertThat(afterAcceptance.statusCode()).isEqualTo(HttpStatus.NOT_FOUND.value());
        assertThat(afterAcceptance.body()).contains("FORM_EXPIRED");
        assertThat(count()).isOne();
    }

    @Test
    void loginKeepsFormsButNewIdentityCannotUseThemAndLogoutDropsThem() throws Exception {
        Browser browser = new Browser("browser-1");
        String sent = browser.open(survey);
        String unsent = browser.open(survey);
        assertThat(browser.submit(survey, sent).statusCode()).isEqualTo(HttpStatus.OK.value());
        String guestSession = browser.cookie("JSESSIONID").orElseThrow();

        browser.signIn("respondent@example.com", true);
        assertThat(browser.cookie("JSESSIONID")).isPresent().get().isNotEqualTo(guestSession);
        assertThat(browser.submit(survey, sent).statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());
        assertThat(browser.submit(survey, unsent).statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());

        assertThat(browser.post("/api/auth/logout", "").statusCode()).isEqualTo(HttpStatus.NO_CONTENT.value());
        browser.fetchCsrfToken();
        assertThat(browser.submit(survey, unsent).statusCode()).isEqualTo(HttpStatus.NOT_FOUND.value());
        assertThat(count()).isOne();
    }

    @Test
    void signedInFormSurvivesReloginOfTheSameUserOnly() throws Exception {
        jdbc.update("update survey set access_mode = 'AUTHENTICATED' where id = ?", survey);
        Browser browser = new Browser("browser-1");
        assertThat(browser.post(BASE + survey, "").statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());
        browser.signIn("first@example.com", true);
        String key = browser.open(survey);

        browser.signIn("second@example.com", true);
        assertThat(browser.submit(survey, key).statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());
        browser.signIn("first@example.com", false);
        assertThat(browser.submit(survey, key).statusCode()).isEqualTo(HttpStatus.OK.value());

        assertThat(count()).isOne();
        assertThat(jdbc.queryForObject("select u.login from submission s join users u on u.id = s.user_id"
                + " where s.survey_id = ?", String.class, survey)).isEqualTo("first@example.com");
    }

    private int count() {
        return jdbc.queryForObject("select count(*) from submission where survey_id = ?", Integer.class, survey);
    }

    private long insert(String sql, Object... parameters) {
        return jdbc.queryForObject(sql + " returning id", Long.class, parameters);
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** Цепочка только для тестового маршрута: гость допускается, CSRF и контекст входа общие с приложением. */
    @TestConfiguration
    static class Routes {

        @Bean
        @Order(Ordered.HIGHEST_PRECEDENCE)
        SecurityFilterChain testAttemptsChain(HttpSecurity http, SecurityContextRepository contextRepository,
                CookieCsrfTokenRepository csrfTokenRepository) {
            http.securityMatcher(BASE + "**")
                    .authorizeHttpRequests(requests -> requests.anyRequest().permitAll())
                    .csrf(csrf -> csrf.spa().csrfTokenRepository(csrfTokenRepository))
                    .securityContext(context -> context.securityContextRepository(contextRepository))
                    .requestCache(AbstractHttpConfigurer::disable);
            return http.build();
        }
    }

    @RestController
    @RequestMapping(BASE)
    static class AttemptController {

        private final SubmissionAttempts attempts;

        AttemptController(SubmissionAttempts attempts) {
            this.attempts = attempts;
        }

        @PostMapping("{surveyId}")
        OpenedForm open(@PathVariable long surveyId, @AuthenticationPrincipal AuthUser user,
                @RequestHeader("X-Test-Browser") String browser, HttpServletRequest request) {
            return attempts.open(SessionAttempts.of(request.getSession()), surveyId, access(user, browser));
        }

        @PostMapping("{surveyId}/submissions")
        Map<String, String> submit(@PathVariable long surveyId, @RequestBody Sent sent,
                @AuthenticationPrincipal AuthUser user, @RequestHeader("X-Test-Browser") String browser,
                HttpServletRequest request) {
            attempts.submit(SessionAttempts.of(request.getSession()), surveyId, sent.key(), access(user, browser),
                    sent.answers());
            return Map.of("status", "ACCEPTED");
        }

        @ExceptionHandler(FormExpiredException.class)
        ResponseEntity<Map<String, String>> expired() {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("code", "FORM_EXPIRED"));
        }

        @ExceptionHandler(SecurityException.class)
        ResponseEntity<Map<String, String>> forbidden() {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("code", "FORBIDDEN"));
        }

        private static SubmissionAccess access(AuthUser user, String browser) {
            Respondent respondent = user == null ? new Respondent(browser, null)
                    : new Respondent("user:" + user.getId(), user.getId());
            return new SubmissionAccess() {
                @Override
                public Respondent requireRespondent(Survey survey) {
                    return respondent;
                }

                @Override
                public void requireNewAttempt(Survey survey, Respondent identified) {
                    // Политика лимита попыток относится к ONL-32, здесь проверяются только сессии.
                }
            };
        }

        record Sent(String key, List<ResponseAnswer> answers) {
        }
    }

    /** HTTP-клиент с хранилищем cookie и меткой браузера, отправляет CSRF-токен из cookie в заголовке. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();
        private final String label;

        Browser(String label) throws IOException, InterruptedException {
            this.label = label;
            fetchCsrfToken();
        }

        void fetchCsrfToken() throws IOException, InterruptedException {
            HttpRequest request = HttpRequest.newBuilder(uri("/api/auth/csrf")).GET().build();
            assertThat(client.send(request, HttpResponse.BodyHandlers.ofString()).statusCode())
                    .isEqualTo(HttpStatus.NO_CONTENT.value());
        }

        void signIn(String login, boolean register) throws IOException, InterruptedException {
            String credentials = jsonMapper.writeValueAsString(Map.of("login", login, "password", PASSWORD));
            if (register) {
                assertThat(post("/api/auth/register", credentials).statusCode()).isEqualTo(HttpStatus.CREATED.value());
            }
            assertThat(post("/api/auth/login", credentials).statusCode()).isEqualTo(HttpStatus.OK.value());
        }

        String open(long surveyId) throws IOException, InterruptedException {
            HttpResponse<String> response = post(BASE + surveyId, "");
            assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value());
            return jsonMapper.readTree(response.body()).get("key").asString();
        }

        HttpResponse<String> submit(long surveyId, String key) throws IOException, InterruptedException {
            String body = jsonMapper.writeValueAsString(Map.of("key", key,
                    "answers", List.of(Map.of("questionId", question, "optionId", yes))));
            return post(BASE + surveyId + "/submissions", body);
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            HttpRequest request = HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .header("X-Test-Browser", label)
                    .header("X-XSRF-TOKEN", cookie("XSRF-TOKEN").orElse(""))
                    .POST(HttpRequest.BodyPublishers.ofString(json))
                    .build();
            return client.send(request, HttpResponse.BodyHandlers.ofString());
        }

        Optional<String> cookie(String name) {
            return cookies.getCookieStore().get(uri("/")).stream()
                    .filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst();
        }
    }
}
