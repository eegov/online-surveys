package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.common.ErrorResponse;
import io.github.eegov.surveys.submission.SubmissionAttempts.OpenedForm;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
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
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.AfterEach;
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
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

/**
 * Интеграция ONL-30 и ONL-32: открытие формы и отправка по ключу с респондентом, которого вычисляет сервер.
 * Настоящие сессии, cookie метки браузера, PostgreSQL. Маршрут {@code /api/test-flow} есть только в этом тесте.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import({RespondentSubmissionIT.Routes.class, RespondentSubmissionIT.FlowController.class})
class RespondentSubmissionIT {

    private static final String PASSWORD = "secret-password";
    private static final String BASE = "/api/test-flow/";
    private static final String PUBLIC = "";
    private static final String TEST = "/test";
    private static final int TWO = 2;
    private static final int FORMS_PER_BROWSER = 4;
    private static final int TEST_PASSES = 3;

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private JdbcTemplate jdbc;

    private Browser owner;
    private long ownerId;
    private long open;
    private long accounts;
    private static final String YES = "Да";
    private static final String NO = "Нет";

    @BeforeEach
    void prepareSurveys() throws Exception {
        jdbc.update("delete from users");
        owner = new Browser();
        ownerId = owner.signIn("owner@example.com", true);
        open = survey("OPEN");
        accounts = survey("AUTHENTICATED");
    }

    @AfterEach
    void printAnonymizedRows() {
        // Обезличенное свидетельство: префикс ключа, первые 6 символов хеша, user_id и is_test.
        jdbc.query("""
                select s.id, s.title, s.attempt_limit,
                       left(p.respondent_key, strpos(p.respondent_key, ':') + 6) as key_head, p.user_id, p.is_test
                from submission p join survey s on s.id = p.survey_id order by p.id
                """, row -> {
                System.out.printf("evidence: survey=%s/%s limit=%s key=%s... user_id=%s is_test=%s%n",
                        row.getLong("id"), row.getString("title"), row.getObject("attempt_limit"),
                        row.getString("key_head"), row.getObject("user_id"), row.getBoolean("is_test"));
            });
    }

    @Test
    void openSurveySeparatesBrowsersAndKeepsSignedInVisitorAnonymous() throws Exception {
        Browser first = new Browser();
        Browser second = new Browser();
        assertThat(first.pass(open, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(second.pass(open, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());

        String key = first.open(open, PUBLIC);
        first.signIn("visitor@example.com", true);
        assertThat(first.submit(open, PUBLIC, key, YES, "").statusCode()).isEqualTo(HttpStatus.OK.value());

        String label = first.cookie(BrowserLabels.COOKIE).orElseThrow();
        List<Map<String, Object>> rows = rows(open);
        int passes = List.of("first", "second", "first after login").size();
        assertThat(rows).hasSize(passes).allSatisfy(row -> assertThat(row)
                .containsEntry("user_id", null).containsEntry("is_test", false));
        assertThat(rows).extracting(row -> row.get("respondent_key").toString())
                .allMatch(k -> k.startsWith("browser:") && !k.contains("@") && !k.contains(label))
                .containsOnlyOnce(rows.get(1).get("respondent_key").toString());
        assertThat(rows.get(0).get("respondent_key")).isEqualTo(rows.get(2).get("respondent_key"));
    }

    @Test
    void authenticatedSurveyBindsAccountAcrossBrowsersAndRejectsGuestAndSwitchedAccount() throws Exception {
        Browser guest = new Browser();
        assertThat(guest.post(BASE + accounts + PUBLIC, "").statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());

        Browser laptop = new Browser();
        long first = laptop.signIn("first@example.com", true);
        Browser phone = new Browser();
        phone.signIn("first@example.com", false);
        Browser other = new Browser();
        long second = other.signIn("second@example.com", true);
        assertThat(laptop.pass(accounts, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(phone.pass(accounts, PUBLIC, NO).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(other.pass(accounts, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());

        String key = laptop.open(accounts, PUBLIC);
        laptop.signIn("second@example.com", false);
        assertThat(laptop.submit(accounts, PUBLIC, key, YES, "").statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());

        assertThat(rows(accounts)).extracting(row -> List.of(row.get("respondent_key"), row.get("user_id"),
                row.get("is_test"))).containsExactly(List.of("user:" + first, first, false),
                List.of("user:" + first, first, false), List.of("user:" + second, second, false));
    }

    @Test
    void ownerTestAttemptIsMarkedRetriedWithoutDuplicateAndOwnPublicPassIsTestToo() throws Exception {
        String key = owner.open(accounts, TEST);
        assertThat(owner.submit(accounts, TEST, key, YES, "").statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(owner.submit(accounts, TEST, key, YES, "").statusCode()).isEqualTo(HttpStatus.OK.value());
        jdbc.update("update survey set status = 'CLOSED' where id = ?", accounts);
        assertThat(owner.submit(accounts, TEST, key, YES, "").statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(owner.submit(accounts, TEST, key, NO, "").statusCode()).isEqualTo(HttpStatus.CONFLICT.value());
        // По своей ссылке автор тот же тестовый респондент: повтор принятой формы подтверждается без новой записи.
        assertThat(owner.submit(accounts, PUBLIC, key, YES, "").statusCode()).isEqualTo(HttpStatus.OK.value());
        jdbc.update("update survey set status = 'PUBLISHED' where id = ?", accounts);
        assertThat(owner.pass(accounts, PUBLIC, NO).statusCode()).isEqualTo(HttpStatus.OK.value());

        Browser stranger = new Browser();
        stranger.signIn("stranger@example.com", true);
        assertThat(stranger.post(BASE + accounts + TEST, "").statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());
        Browser guest = new Browser();
        assertThat(guest.post(BASE + open + TEST, "").statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());

        assertThat(rows(accounts)).extracting(row -> List.of(row.get("respondent_key"), row.get("user_id"),
                row.get("is_test"))).containsExactly(List.of("test:" + ownerId, ownerId, true),
                List.of("test:" + ownerId, ownerId, true));
        assertThat(jdbc.queryForObject("select count(*) from answer a join submission s on s.id = a.submission_id"
                + " where not s.is_test", Integer.class)).isZero();
    }

    @Test
    void forgedRequestFieldsDoNotChangeServerComputedRespondent() throws Exception {
        Browser visitor = new Browser();
        long visitorId = visitor.signIn("visitor@example.com", true);
        String forged = ", \"test\": true, \"userId\": " + ownerId + ", \"respondentKey\": \"test:" + ownerId + "\"";

        String key = visitor.open(accounts, PUBLIC);
        assertThat(visitor.submit(accounts, PUBLIC, key, YES, forged).statusCode()).isEqualTo(HttpStatus.OK.value());
        Browser guest = new Browser();
        String guestKey = guest.open(open, PUBLIC);
        assertThat(guest.submit(open, PUBLIC, guestKey, YES, forged).statusCode()).isEqualTo(HttpStatus.OK.value());

        assertThat(rows(accounts)).extracting(row -> List.of(row.get("respondent_key"), row.get("user_id"),
                row.get("is_test"))).containsExactly(List.of("user:" + visitorId, visitorId, false));
        assertThat(rows(open)).singleElement().satisfies(row -> assertThat(row)
                .containsEntry("user_id", null).containsEntry("is_test", false));
    }

    @Test
    void openSurveyAllowsExactlyLimitPerBrowserAndRefusesFormBeyondIt() throws Exception {
        long limited = survey("OPEN", TWO);
        long other = survey("OPEN", TWO);
        Browser first = new Browser();
        assertThat(first.pass(limited, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(first.pass(limited, PUBLIC, NO).statusCode()).isEqualTo(HttpStatus.OK.value());

        HttpResponse<String> beyond = first.post(BASE + limited, "");
        assertLimit(beyond);
        assertThat(beyond.body()).doesNotContain("Согласны", "key");
        assertThat(first.pass(other, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        Browser cleared = new Browser();
        assertThat(cleared.pass(limited, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());

        List<Map<String, Object>> rows = rows(limited);
        assertThat(rows).hasSize(TWO + 1);
        assertThat(rows.get(0).get("respondent_key")).isEqualTo(rows.get(1).get("respondent_key"))
                .isNotEqualTo(rows.get(TWO).get("respondent_key"));
    }

    @Test
    void authenticatedLimitFollowsAccountAcrossBrowsers() throws Exception {
        long limited = survey("AUTHENTICATED", 1);
        Browser laptop = new Browser();
        long first = laptop.signIn("first@example.com", true);
        assertThat(laptop.pass(limited, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertLimit(laptop.post(BASE + limited, ""));

        Browser cleared = new Browser();
        cleared.signIn("first@example.com", false);
        assertLimit(cleared.post(BASE + limited, ""));
        Browser other = new Browser();
        long second = other.signIn("second@example.com", true);
        assertThat(other.pass(limited, PUBLIC, NO).statusCode()).isEqualTo(HttpStatus.OK.value());

        assertThat(rows(limited)).extracting(row -> row.get("respondent_key"))
                .containsExactly("user:" + first, "user:" + second);
    }

    @Test
    void limitIsCheckedAgainWhenEarlierOpenedFormIsSubmitted() throws Exception {
        long limited = survey("OPEN", 1);
        Browser visitor = new Browser();
        String earlier = visitor.open(limited, PUBLIC);
        String later = visitor.open(limited, PUBLIC);

        assertThat(visitor.submit(limited, PUBLIC, later, YES, "").statusCode()).isEqualTo(HttpStatus.OK.value());
        assertLimit(visitor.submit(limited, PUBLIC, earlier, NO, ""));
        assertThat(rows(limited)).hasSize(1);
    }

    @Test
    void authorTestAttemptsDoNotConsumeLimit() throws Exception {
        long limited = survey("AUTHENTICATED", 1);
        for (int i = 0; i < TEST_PASSES; i++) {
            assertThat(owner.pass(limited, TEST, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        }
        assertThat(owner.pass(limited, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(owner.pass(limited, PUBLIC, NO).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(owner.pass(limited, TEST, NO).statusCode()).isEqualTo(HttpStatus.OK.value());

        assertThat(rows(limited)).extracting(row -> row.get("is_test")).containsOnly(true)
                .hasSize(TEST_PASSES + 1 + 1 + 1);
    }

    @Test
    void concurrentSubmissionsWithOneRemainingAttemptSaveOnlyOne() throws Exception {
        long limited = survey("AUTHENTICATED", TWO);
        Browser laptop = new Browser();
        laptop.signIn("first@example.com", true);
        Browser phone = new Browser();
        phone.signIn("first@example.com", false);
        assertThat(laptop.pass(limited, PUBLIC, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        List<String> laptopForms = new ArrayList<>();
        List<String> phoneForms = new ArrayList<>();
        for (int i = 0; i < FORMS_PER_BROWSER; i++) {
            laptopForms.add(laptop.open(limited, PUBLIC));
            phoneForms.add(phone.open(limited, PUBLIC));
        }

        List<CompletableFuture<HttpResponse<String>>> sent = new ArrayList<>();
        for (int i = 0; i < FORMS_PER_BROWSER; i++) {
            sent.add(laptop.submitAsync(limited, laptopForms.get(i), YES));
            sent.add(phone.submitAsync(limited, phoneForms.get(i), NO));
        }
        List<HttpResponse<String>> responses = sent.stream().map(CompletableFuture::join).toList();

        assertThat(responses).filteredOn(r -> r.statusCode() == HttpStatus.OK.value()).hasSize(1);
        assertThat(responses).filteredOn(r -> r.statusCode() != HttpStatus.OK.value())
                .hasSize(TWO * FORMS_PER_BROWSER - 1).allSatisfy(RespondentSubmissionIT::assertLimit);
        assertThat(rows(limited)).hasSize(TWO);
    }

    @Test
    void retryAfterLostConfirmationIsAcceptedAgainWithoutConsumingLimit() throws Exception {
        long limited = survey("OPEN", 1);
        Browser visitor = new Browser();
        String key = visitor.open(limited, PUBLIC);
        HttpResponse<String> lost = visitor.submit(limited, PUBLIC, key, YES, "");
        assertThat(lost.statusCode()).isEqualTo(HttpStatus.OK.value());

        HttpResponse<String> retry = visitor.submit(limited, PUBLIC, key, YES, "");
        assertThat(retry.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(retry.body()).isEqualTo(lost.body());
        assertThat(visitor.submit(limited, PUBLIC, key, NO, "").statusCode()).isEqualTo(HttpStatus.CONFLICT.value());
        assertLimit(visitor.post(BASE + limited, ""));
        assertThat(rows(limited)).hasSize(1);
    }

    private static void assertLimit(HttpResponse<String> response) {
        assertThat(response.statusCode()).isEqualTo(HttpStatus.CONFLICT.value());
        assertThat(response.body()).contains("\"limitReached\"");
    }

    private List<Map<String, Object>> rows(long survey) {
        return jdbc.queryForList(
                "select respondent_key, user_id, is_test from submission where survey_id = ? order by id", survey);
    }

    private long survey(String mode) {
        return survey(mode, null);
    }

    private long survey(String mode, Integer limit) {
        long id = jdbc.queryForObject("insert into survey (author_id, title, status, access_mode, attempt_limit)"
                + " values (?, ?, 'PUBLISHED', ?, ?) returning id", Long.class, ownerId, mode, mode, limit);
        long question = jdbc.queryForObject("insert into question (survey_id, position, type, text, required)"
                + " values (?, 1, 'SINGLE_CHOICE', 'Согласны?', true) returning id", Long.class, id);
        jdbc.update("insert into answer_option (question_id, position, text) values (?, 1, ?), (?, 2, ?)",
                question, YES, question, NO);
        return id;
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** Цепочка только для тестового маршрута: гость допускается, CSRF и контекст входа общие с приложением. */
    @TestConfiguration
    static class Routes {

        @Bean
        @Order(Ordered.HIGHEST_PRECEDENCE)
        SecurityFilterChain testFlowChain(HttpSecurity http, SecurityContextRepository contextRepository,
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
    static class FlowController {

        private final SubmissionAttempts attempts;
        private final RespondentIdentities identities;
        private final BrowserLabels labels;
        private final SubmissionLimits limits;

        FlowController(SubmissionAttempts attempts, RespondentIdentities identities, BrowserLabels labels,
                SubmissionLimits limits) {
            this.attempts = attempts;
            this.identities = identities;
            this.labels = labels;
            this.limits = limits;
        }

        @PostMapping("{surveyId}")
        OpenedForm open(@PathVariable long surveyId, @AuthenticationPrincipal AuthUser user,
                HttpServletRequest request, HttpServletResponse response) {
            return attempts.open(SessionAttempts.of(request.getSession()), surveyId,
                    IdentifiedAccess.respondent(identities, limits, user, labels.resolve(request, response)));
        }

        @PostMapping("{surveyId}/test")
        OpenedForm openTest(@PathVariable long surveyId, @AuthenticationPrincipal AuthUser user,
                HttpServletRequest request) {
            return attempts.open(SessionAttempts.of(request.getSession()), surveyId,
                    IdentifiedAccess.authorTest(identities, limits, user));
        }

        @PostMapping("{surveyId}/submissions")
        Map<String, String> submit(@PathVariable long surveyId, @RequestBody Sent sent,
                @AuthenticationPrincipal AuthUser user, HttpServletRequest request, HttpServletResponse response) {
            attempts.submit(SessionAttempts.of(request.getSession()), surveyId, sent.key(),
                    IdentifiedAccess.respondent(identities, limits, user, labels.resolve(request, response)),
                    sent.answers());
            return Map.of("status", "ACCEPTED");
        }

        @PostMapping("{surveyId}/test/submissions")
        Map<String, String> submitTest(@PathVariable long surveyId, @RequestBody Sent sent,
                @AuthenticationPrincipal AuthUser user, HttpServletRequest request) {
            attempts.submit(SessionAttempts.of(request.getSession()), surveyId, sent.key(),
                    IdentifiedAccess.authorTest(identities, limits, user), sent.answers());
            return Map.of("status", "ACCEPTED");
        }

        @ExceptionHandler(SecurityException.class)
        ResponseEntity<Map<String, String>> forbidden(SecurityException e) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("code", e.getClass().getSimpleName()));
        }

        @ExceptionHandler(AnswersAlreadySubmittedException.class)
        ResponseEntity<Map<String, String>> conflict() {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("code", "ALREADY_SUBMITTED"));
        }

        @ExceptionHandler(AttemptLimitExceededException.class)
        ResponseEntity<ErrorResponse> limit() {
            SurveyDenial limit = SurveyDenial.LIMIT_REACHED;
            return ResponseEntity.status(limit.status()).body(limit.response());
        }

        @ExceptionHandler(FormExpiredException.class)
        ResponseEntity<Map<String, String>> expired() {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("code", "FORM_EXPIRED"));
        }

        record Sent(String key, List<ResponseAnswer> answers) {
        }
    }

    /** HTTP-клиент с хранилищем cookie, отправляет CSRF-токен из cookie в заголовке. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        Browser() throws IOException, InterruptedException {
            HttpRequest request = HttpRequest.newBuilder(uri("/api/auth/csrf")).GET().build();
            assertThat(client.send(request, HttpResponse.BodyHandlers.ofString()).statusCode())
                    .isEqualTo(HttpStatus.NO_CONTENT.value());
        }

        long signIn(String login, boolean register) throws IOException, InterruptedException {
            String credentials = jsonMapper.writeValueAsString(Map.of("login", login, "password", PASSWORD));
            if (register) {
                assertThat(post("/api/auth/register", credentials).statusCode()).isEqualTo(HttpStatus.CREATED.value());
            }
            HttpResponse<String> loginResponse = post("/api/auth/login", credentials);
            assertThat(loginResponse.statusCode()).isEqualTo(HttpStatus.OK.value());
            return jsonMapper.readTree(loginResponse.body()).get("id").asLong();
        }

        String open(long surveyId, String route) throws IOException, InterruptedException {
            HttpResponse<String> response = post(BASE + surveyId + route, "");
            assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value());
            return jsonMapper.readTree(response.body()).get("key").asString();
        }

        HttpResponse<String> pass(long surveyId, String route, String option)
                throws IOException, InterruptedException {
            return submit(surveyId, route, open(surveyId, route), option, "");
        }

        HttpResponse<String> submit(long surveyId, String route, String key, String option, String extra)
                throws IOException, InterruptedException {
            return post(BASE + surveyId + route + "/submissions", body(surveyId, key, option, extra));
        }

        private String body(long surveyId, String key, String option, String extra) {
            Map<String, Object> chosen = jdbc.queryForMap("select o.id, o.question_id from answer_option o"
                    + " join question q on q.id = o.question_id where q.survey_id = ? and o.text = ?",
                    surveyId, option);
            return "{\"key\": \"" + key + "\", \"answers\": [{\"questionId\": " + chosen.get("question_id")
                    + ", \"optionId\": " + chosen.get("id") + "}]" + extra + "}";
        }

        CompletableFuture<HttpResponse<String>> submitAsync(long surveyId, String key, String option) {
            return client.sendAsync(request(BASE + surveyId + "/submissions", body(surveyId, key, option, "")),
                    HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            return client.send(request(path, json), HttpResponse.BodyHandlers.ofString());
        }

        private HttpRequest request(String path, String json) {
            return HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .header("X-XSRF-TOKEN", cookie("XSRF-TOKEN").orElse(""))
                    .POST(HttpRequest.BodyPublishers.ofString(json))
                    .build();
        }

        Optional<String> cookie(String name) {
            return cookies.getCookieStore().get(uri("/")).stream()
                    .filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst();
        }
    }
}
