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
import java.util.List;
import java.util.Map;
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
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Доступность опроса перед выдачей формы (ONL-19) по публичной ссылке: четыре причины отказа, отсутствие данных
 * опроса в отказе и подтверждение уже принятой формы. Настоящие сессии и cookie, PostgreSQL. Маршрут
 * {@code /api/test-public} есть только в этом тесте и повторяет то, что должен сделать HTTP-слой ONL-30.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import({SurveyAvailabilityIT.Routes.class, SurveyAvailabilityIT.PublicController.class})
class SurveyAvailabilityIT {

    private static final String BASE = "/api/test-public/";
    private static final String QUESTION = "Секретный вопрос";
    private static final String YES = "Вариант-да";
    private static final String NO = "Вариант-нет";
    private static final String TITLE = "Название-опроса";

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private JdbcTemplate jdbc;

    private long author;

    @BeforeEach
    void prepareAuthor() {
        jdbc.update("delete from users");
        author = jdbc.queryForObject("insert into users (email, password_hash) values ('author@example.com', 'x')"
                + " returning id", Long.class);
    }

    @Test
    void unknownMalformedAndDraftLinksAreIndistinguishable() throws Exception {
        Browser visitor = new Browser();
        long draft = survey("DRAFT", "OPEN", null);

        List<HttpResponse<String>> denied = List.of(visitor.open(UUID.randomUUID().toString().replace("-", "")),
                visitor.open("bad"), visitor.open("0000000000000000" + draft), visitor.open(String.valueOf(draft)));

        assertThat(denied).allSatisfy(response -> assertDenied(response, SurveyDenial.UNPUBLISHED, draft));
        assertThat(denied).extracting(HttpResponse::body).containsOnly(denied.getFirst().body());
    }

    @Test
    void publishedSurveyIsFoundByPublicIdOnly() throws Exception {
        String publicId = publicId(survey("PUBLISHED", "OPEN", null));
        long internal = jdbc.queryForObject("select id from survey where public_id = ?", Long.class, publicId);
        Browser visitor = new Browser();

        HttpResponse<String> opened = visitor.open(publicId);
        assertThat(opened.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(opened.body()).contains(QUESTION, YES, NO);
        assertDenied(visitor.open(String.valueOf(internal)), SurveyDenial.UNPUBLISHED, internal);
    }

    @Test
    void closedLoginAndLimitDenialsCarryNoSurveyData() throws Exception {
        long closed = survey("CLOSED", "AUTHENTICATED", null);
        long accounts = survey("PUBLISHED", "AUTHENTICATED", null);
        long limited = survey("PUBLISHED", "OPEN", 1);
        Browser guest = new Browser();

        assertDenied(guest.open(publicId(closed)), SurveyDenial.CLOSED, closed);
        assertDenied(guest.open(publicId(accounts)), SurveyDenial.LOGIN_REQUIRED, accounts);
        assertThat(guest.pass(publicId(limited), YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertDenied(guest.open(publicId(limited)), SurveyDenial.LIMIT_REACHED, limited);

        Browser member = new Browser();
        member.signIn("member@example.com");
        assertThat(member.open(publicId(accounts)).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertDenied(member.open(publicId(closed)), SurveyDenial.CLOSED, closed);
    }

    @Test
    void acceptedFormIsConfirmedAgainAfterCloseAndLimit() throws Exception {
        long limited = survey("PUBLISHED", "OPEN", 1);
        String publicId = publicId(limited);
        Browser visitor = new Browser();
        String key = visitor.key(visitor.open(publicId));
        assertThat(visitor.submit(publicId, key, YES).statusCode()).isEqualTo(HttpStatus.OK.value());

        jdbc.update("update survey set status = 'CLOSED' where id = ?", limited);
        assertThat(visitor.submit(publicId, key, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertDenied(visitor.open(publicId), SurveyDenial.CLOSED, limited);
        jdbc.update("update survey set status = 'PUBLISHED' where id = ?", limited);
        assertThat(visitor.submit(publicId, key, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertDenied(visitor.open(publicId), SurveyDenial.LIMIT_REACHED, limited);

        assertThat(jdbc.queryForObject("select count(*) from submission where survey_id = ?", Integer.class, limited))
                .isOne();
    }

    @Test
    void surveyClosedBetweenOpeningAndSendingRejectsNewAnswers() throws Exception {
        long survey = survey("PUBLISHED", "OPEN", null);
        Browser visitor = new Browser();
        String key = visitor.key(visitor.open(publicId(survey)));
        jdbc.update("update survey set status = 'CLOSED' where id = ?", survey);

        assertDenied(visitor.submit(publicId(survey), key, YES), SurveyDenial.CLOSED, survey);
        assertThat(jdbc.queryForObject("select count(*) from submission", Integer.class)).isZero();
    }

    @Test
    void otherFailuresAreNotReportedAsUnavailability() throws Exception {
        long accounts = survey("PUBLISHED", "AUTHENTICATED", null);
        long open = survey("PUBLISHED", "OPEN", null);
        Browser member = new Browser();
        member.signIn("first@example.com");
        String key = member.key(member.open(publicId(accounts)));
        member.signIn("second@example.com");
        HttpResponse<String> switched = member.submit(publicId(accounts), key, YES);

        Browser visitor = new Browser();
        String stale = visitor.key(visitor.open(publicId(open)));
        jdbc.update("update question set text = 'Изменён' where survey_id = ?", open);
        HttpResponse<String> changed = visitor.submit(publicId(open), stale, YES);

        assertThat(code(switched)).isEqualTo("OTHER_SECURITY");
        assertThat(code(changed)).isEqualTo("OTHER_STATE");
    }

    private void assertDenied(HttpResponse<String> response, SurveyDenial denial, long survey) throws Exception {
        assertThat(response.statusCode()).isEqualTo(denial.status().value());
        assertThat(jsonMapper.readValue(response.body(), Map.class))
                .isEqualTo(Map.of("code", denial.code(), "message", denial.message()));
        assertThat(response.body()).doesNotContain(QUESTION, YES, NO, TITLE, "key", String.valueOf(survey));
        System.out.printf("evidence: %s %s%n", response.statusCode(), response.body());
    }

    private String code(HttpResponse<String> response) {
        return jsonMapper.readTree(response.body()).get("code").asString();
    }

    private long survey(String status, String mode, Integer limit) {
        String publicId = "DRAFT".equals(status) ? null : UUID.randomUUID().toString().replace("-", "");
        long id = jdbc.queryForObject("insert into survey (author_id, title, status, access_mode, attempt_limit,"
                + " public_id) values (?, ?, ?, ?, ?, ?) returning id", Long.class, author, TITLE, status, mode, limit,
                publicId);
        long question = jdbc.queryForObject("insert into question (survey_id, position, type, text, required)"
                + " values (?, 1, 'SINGLE_CHOICE', ?, true) returning id", Long.class, id, QUESTION);
        jdbc.update("insert into answer_option (question_id, position, text) values (?, 1, ?), (?, 2, ?)",
                question, YES, question, NO);
        return id;
    }

    private String publicId(long survey) {
        return jdbc.queryForObject("select public_id from survey where id = ?", String.class, survey);
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    @TestConfiguration
    static class Routes {

        @Bean
        @Order(Ordered.HIGHEST_PRECEDENCE)
        SecurityFilterChain testPublicChain(HttpSecurity http, SecurityContextRepository contextRepository,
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
    static class PublicController {

        private final PublicSurveyForms forms;
        private final RespondentIdentities identities;
        private final SubmissionLimits limits;
        private final BrowserLabels labels;

        PublicController(PublicSurveyForms forms, RespondentIdentities identities, SubmissionLimits limits,
                BrowserLabels labels) {
            this.forms = forms;
            this.identities = identities;
            this.limits = limits;
            this.labels = labels;
        }

        @PostMapping("{publicId}")
        OpenedForm open(@PathVariable String publicId, @AuthenticationPrincipal AuthUser user,
                HttpServletRequest request, HttpServletResponse response) {
            return forms.open(SessionAttempts.of(request.getSession()), publicId,
                    IdentifiedAccess.respondent(identities, limits, user, labels.resolve(request, response)));
        }

        @PostMapping("{publicId}/submissions")
        Map<String, String> submit(@PathVariable String publicId, @RequestBody Sent sent,
                @AuthenticationPrincipal AuthUser user, HttpServletRequest request, HttpServletResponse response) {
            forms.submit(SessionAttempts.of(request.getSession()), publicId, sent.key(),
                    IdentifiedAccess.respondent(identities, limits, user, labels.resolve(request, response)),
                    sent.answers());
            return Map.of("status", "ACCEPTED");
        }

        /** Сначала причины недоступности по точному типу, затем остальные ошибки своими кодами. */
        @ExceptionHandler(RuntimeException.class)
        ResponseEntity<ErrorResponse> failure(RuntimeException error) {
            return SurveyDenial.of(error)
                    .map(denial -> ResponseEntity.status(denial.status()).body(denial.response()))
                    .orElseGet(() -> other(error));
        }

        private static ResponseEntity<ErrorResponse> other(RuntimeException error) {
            if (error instanceof SecurityException) {
                return ResponseEntity.status(HttpStatus.FORBIDDEN).body(new ErrorResponse("OTHER_SECURITY", ""));
            }
            if (error instanceof IllegalStateException) {
                return ResponseEntity.status(HttpStatus.CONFLICT).body(new ErrorResponse("OTHER_STATE", ""));
            }
            throw error;
        }

        record Sent(String key, List<ResponseAnswer> answers) {
        }
    }

    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        Browser() throws IOException, InterruptedException {
            HttpRequest request = HttpRequest.newBuilder(uri("/api/auth/csrf")).GET().build();
            assertThat(client.send(request, HttpResponse.BodyHandlers.ofString()).statusCode())
                    .isEqualTo(HttpStatus.NO_CONTENT.value());
        }

        void signIn(String email) throws IOException, InterruptedException {
            String credentials = jsonMapper.writeValueAsString(Map.of("email", email, "password", "secret-password"));
            post("/api/auth/register", credentials);
            assertThat(post("/api/auth/login", credentials).statusCode()).isEqualTo(HttpStatus.OK.value());
        }

        HttpResponse<String> open(String publicId) throws IOException, InterruptedException {
            return post(BASE + publicId, "");
        }

        String key(HttpResponse<String> opened) {
            assertThat(opened.statusCode()).isEqualTo(HttpStatus.OK.value());
            JsonNode body = jsonMapper.readTree(opened.body());
            return body.get("key").asString();
        }

        HttpResponse<String> pass(String publicId, String option) throws IOException, InterruptedException {
            return submit(publicId, key(open(publicId)), option);
        }

        HttpResponse<String> submit(String publicId, String key, String option)
                throws IOException, InterruptedException {
            Map<String, Object> chosen = jdbc.queryForMap("select o.id, o.question_id from answer_option o"
                    + " join question q on q.id = o.question_id join survey s on s.id = q.survey_id"
                    + " where s.public_id = ? and o.text = ?", publicId, option);
            String body = "{\"key\": \"" + key + "\", \"answers\": [{\"questionId\": " + chosen.get("question_id")
                    + ", \"optionId\": " + chosen.get("id") + "}]}";
            return post(BASE + publicId + "/submissions", body);
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            HttpRequest request = HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .header("X-XSRF-TOKEN", cookies.getCookieStore().get(uri("/")).stream()
                            .filter(cookie -> cookie.getName().equals("XSRF-TOKEN"))
                            .map(HttpCookie::getValue).findFirst().orElse(""))
                    .POST(HttpRequest.BodyPublishers.ofString(json))
                    .build();
            return client.send(request, HttpResponse.BodyHandlers.ofString());
        }
    }
}
