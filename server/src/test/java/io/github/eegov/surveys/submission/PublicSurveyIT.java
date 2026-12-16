package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import io.github.eegov.surveys.statistics.SurveyResults;
import io.github.eegov.surveys.statistics.SurveyResults.Reach;
import io.github.eegov.surveys.statistics.SurveyStatisticsService;
import java.io.IOException;
import java.math.BigDecimal;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Боевые маршруты респондента {@code /api/public/surveys/{publicId}} через настоящий HTTP: сессии, cookie, CSRF,
 * PostgreSQL. Подменены только часы форм, чтобы проверить истечение без ожидания.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(PublicSurveyIT.Clocks.class)
class PublicSurveyIT {

    private static final String BASE = "/api/public/surveys/";
    private static final String QUESTION = "Секретный вопрос";
    private static final String YES = "Вариант-да";
    private static final String NO = "Вариант-нет";
    private static final String TITLE = "Название-опроса";
    private static final String AUTHOR = "author@example.com";
    private static final int PARALLEL = 6;
    private static final long REACH_SUBMISSIONS = 11;
    private static final long REACH_RESPONDENTS = 7;
    private static final int REPEATING_BROWSER_PASSES = 4;
    private static final MutableClock CLOCK = new MutableClock();

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private SurveyStatisticsService statistics;

    private long author;

    @BeforeEach
    void prepareAuthor() {
        jdbc.update("delete from users");
        author = jdbc.queryForObject("insert into users (email, password_hash) values (?, 'x') returning id",
                Long.class, AUTHOR);
    }

    @Test
    void guestOpensAndSubmitsWithCookiesAndRetryIsConfirmed() throws Exception {
        String survey = survey("OPEN", null);
        Browser guest = new Browser();

        HttpResponse<String> opened = guest.post(BASE + survey, null);
        assertThat(opened.statusCode()).isEqualTo(HttpStatus.OK.value());
        JsonNode body = jsonMapper.readTree(opened.body());
        assertThat(body.get("form").get("questions").get(0).get("text").asString()).isEqualTo(QUESTION);
        assertThat(guest.cookie("JSESSIONID")).isNotNull();
        assertThat(guest.cookie(BrowserLabels.COOKIE)).isNotNull();
        String key = body.get("key").asString();

        HttpResponse<String> accepted = guest.submit(survey, key, YES);
        assertThat(accepted.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(jsonMapper.readTree(accepted.body()).get("accepted").asBoolean()).isTrue();
        HttpResponse<String> lostAndRetried = guest.submit(survey, key, YES);
        assertThat(lostAndRetried.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(lostAndRetried.body()).isEqualTo(accepted.body());
        assertError(guest.submit(survey, key, NO), HttpStatus.CONFLICT, "ANSWERS_ALREADY_SUBMITTED");
        assertThat(rows()).isOne();
    }

    @Test
    void reachCountsRepeatsPerBrowserLabelAndAccountAndExcludesTestSubmissions() throws Exception {
        String open = survey("OPEN", null);
        // 4 + 2 + 1 × 5 = 11 прохождений от 7 меток браузера, повторных 4.
        int[] passesPerBrowser = {REPEATING_BROWSER_PASSES, 2, 1, 1, 1, 1, 1};
        for (int passes : passesPerBrowser) {
            Browser guest = new Browser();
            for (int i = 0; i < passes; i++) {
                assertThat(guest.pass(open, i % 2 == 0 ? YES : NO).statusCode()).isEqualTo(HttpStatus.OK.value());
            }
        }
        long openId = surveyId(open);
        jdbc.update("insert into submission (survey_id, respondent_key, user_id, is_test) values"
                + " (?, 'test:' || ?, ?, true), (?, 'test:' || ?, ?, true)", openId, author, author, openId, author,
                author);
        Reach openReach = statistics.get(author, openId).orElseThrow().reach();
        System.out.printf("evidence: reach OPEN rows=%d completed=%d %s%n", rows(),
                statistics.get(author, openId).orElseThrow().completedCount(), openReach);
        assertThat(statistics.get(author, openId).orElseThrow().completedCount()).isEqualTo(REACH_SUBMISSIONS);
        assertThat(openReach).isEqualTo(
                new Reach(REACH_RESPONDENTS, new BigDecimal("1.57"), new BigDecimal("36.36"), true));

        String closed = survey("AUTHENTICATED", null);
        Browser laptop = new Browser();
        laptop.signIn("reach-one@example.test");
        Browser phone = new Browser();
        phone.signIn("reach-one@example.test");
        Browser other = new Browser();
        other.signIn("reach-two@example.test");
        for (Browser browser : List.of(laptop, laptop, phone, other)) {
            assertThat(browser.pass(closed, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        }
        Reach closedReach = statistics.get(author, surveyId(closed)).orElseThrow().reach();
        System.out.printf("evidence: reach AUTHENTICATED %s%n", closedReach);
        assertThat(closedReach).isEqualTo(new Reach(2, new BigDecimal("2.00"), new BigDecimal("50.00"), false));
        assertThat(statistics.get(author, surveyId(survey("OPEN", null))).orElseThrow().reach())
                .isEqualTo(new Reach(0, null, null, true));
    }

    @Test
    void authorOwnPublicSubmissionIsTestInBothModesAndLeavesStatisticsReachAndLimitIntact() throws Exception {
        for (String mode : List.of("OPEN", "AUTHENTICATED")) {
            Browser owner = new Browser();
            owner.signIn("owner-" + mode.toLowerCase() + "@example.test");
            author = jdbc.queryForObject("select id from users where email = ?", Long.class,
                    "owner-" + mode.toLowerCase() + "@example.test");
            String survey = survey(mode, 1);
            long id = surveyId(survey);
            Browser respondent = new Browser();
            if ("AUTHENTICATED".equals(mode)) {
                respondent.signIn("respondent-" + mode.toLowerCase() + "@example.test");
            }

            assertThat(owner.pass(survey, NO).statusCode()).isEqualTo(HttpStatus.OK.value());
            assertThat(owner.pass(survey, NO).statusCode()).isEqualTo(HttpStatus.OK.value());
            assertThat(respondent.pass(survey, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
            assertDenied(respondent.post(BASE + survey, null), SurveyDenial.LIMIT_REACHED);

            List<Map<String, Object>> rows = jdbc.queryForList("select respondent_key, user_id, is_test"
                    + " from submission where survey_id = ? order by id", id);
            System.out.printf("evidence: author-own %s rows %s%n", mode, rows.stream()
                    .map(row -> String.valueOf(row.get("respondent_key")).replaceAll(":.*", ":")
                            + " user=" + (row.get("user_id") != null) + " test=" + row.get("is_test")).toList());
            assertThat(rows).extracting(row -> row.get("is_test")).containsExactly(true, true, false);
            assertThat(rows.subList(0, 2)).allSatisfy(row -> assertThat(row)
                    .containsEntry("respondent_key", "test:" + author).containsEntry("user_id", author)
                    .containsEntry("is_test", true));
            assertThat(rows.get(2)).containsEntry("is_test", false);
            assertThat((String) rows.get(2).get("respondent_key"))
                    .startsWith("OPEN".equals(mode) ? "browser:" : "user:");

            var results = statistics.get(author, id).orElseThrow();
            System.out.printf("evidence: author-own %s completed=%d %s%n", mode, results.completedCount(),
                    results.reach());
            assertThat(results.completedCount()).isOne();
            assertThat(results.reach()).isEqualTo(new Reach(1, new BigDecimal("1.00"), new BigDecimal("0.00"),
                    "OPEN".equals(mode)));
            assertThat(((SurveyResults.ChoiceResult) results.questions().getFirst()).distribution())
                    .extracting(SurveyResults.DistributionRow::text, SurveyResults.DistributionRow::count)
                    .contains(tuple(YES, 1L), tuple(NO, 0L));
        }
    }

    @Test
    void skippedRequiredQuestionIsRejectedWithoutSavingAndOptionalMayBeSkipped() throws Exception {
        String survey = survey("OPEN", null);
        Browser guest = new Browser();
        String key = guest.open(survey);
        String empty = "{\"key\": \"" + key + "\", \"answers\": []}";

        HttpResponse<String> rejected = guest.post(BASE + survey + "/submissions", empty);
        assertError(rejected, HttpStatus.BAD_REQUEST, "VALIDATION_ERROR");
        assertThat(jsonMapper.readTree(rejected.body()).get("message").asString())
                .isEqualTo("Пропущен обязательный вопрос");
        assertThat(rows()).isZero();
        assertThat(jdbc.queryForObject("select count(*) from answer", Integer.class)).isZero();
        assertThat(guest.submit(survey, key, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(rows()).isOne();

        jdbc.update("update question set required = false where survey_id ="
                + " (select id from survey where public_id = ?)", survey);
        Browser other = new Browser();
        String otherKey = other.open(survey);
        HttpResponse<String> accepted = other.post(BASE + survey + "/submissions",
                "{\"key\": \"" + otherKey + "\", \"answers\": []}");
        assertThat(accepted.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(rows()).isEqualTo(2);
    }

    @Test
    void blankTextForRequiredQuestionIsRejectedWithoutSaving() throws Exception {
        String survey = survey("OPEN", null);
        long surveyId = jdbc.queryForObject("select id from survey where public_id = ?", Long.class, survey);
        long text = jdbc.queryForObject("insert into question (survey_id, position, type, text, required)"
                + " values (?, 2, 'TEXT', 'Почему?', true) returning id", Long.class, surveyId);
        Map<String, Object> yes = jdbc.queryForMap("select o.id, o.question_id from answer_option o"
                + " join question q on q.id = o.question_id where q.survey_id = ? and o.text = ?", surveyId, YES);
        Browser guest = new Browser();
        String key = guest.open(survey);
        String answers = "{\"key\": \"%s\", \"answers\": [{\"questionId\": %s, \"optionId\": %s},"
                + " {\"questionId\": %d, \"textValue\": \"%s\"}]}";

        HttpResponse<String> blank = guest.post(BASE + survey + "/submissions",
                answers.formatted(key, yes.get("question_id"), yes.get("id"), text, "   "));
        assertError(blank, HttpStatus.BAD_REQUEST, "VALIDATION_ERROR");
        assertThat(rows()).isZero();
        assertThat(jdbc.queryForObject("select count(*) from answer", Integer.class)).isZero();

        HttpResponse<String> filled = guest.post(BASE + survey + "/submissions",
                answers.formatted(key, yes.get("question_id"), yes.get("id"), text, "Нужен ответ"));
        assertThat(filled.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(jdbc.queryForObject("select text_value from answer where question_id = ?", String.class, text))
                .isEqualTo("Нужен ответ");
    }

    @Test
    void acceptedFormIsConfirmedAfterCloseAndAfterLimit() throws Exception {
        String survey = survey("OPEN", 1);
        Browser guest = new Browser();
        String key = guest.open(survey);
        assertThat(guest.submit(survey, key, YES).statusCode()).isEqualTo(HttpStatus.OK.value());

        assertThat(guest.submit(survey, key, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertDenied(guest.post(BASE + survey, null), SurveyDenial.LIMIT_REACHED);
        jdbc.update("update survey set status = 'CLOSED' where public_id = ?", survey);
        HttpResponse<String> afterClose = guest.submit(survey, key, YES);
        assertThat(afterClose.statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(jsonMapper.readTree(afterClose.body()).get("accepted").asBoolean()).isTrue();
        assertDenied(guest.post(BASE + survey, null), SurveyDenial.CLOSED);
        assertThat(rows()).isOne();
    }

    @Test
    void newFormIsRejectedWhenSurveyClosesBeforeSubmit() throws Exception {
        String survey = survey("OPEN", null);
        Browser guest = new Browser();
        String key = guest.open(survey);
        jdbc.update("update survey set status = 'CLOSED' where public_id = ?", survey);

        assertDenied(guest.submit(survey, key, YES), SurveyDenial.CLOSED);
        assertThat(rows()).isZero();
    }

    @Test
    void csrfIsRequiredAndNotReportedAsLoginRequired() throws Exception {
        String survey = survey("AUTHENTICATED", null);
        Browser guest = new Browser();

        assertError(guest.postWithoutCsrf(BASE + survey), HttpStatus.FORBIDDEN, "CSRF_INVALID");
        assertError(guest.postWithoutCsrf(BASE + survey + "/submissions"), HttpStatus.FORBIDDEN, "CSRF_INVALID");
        assertDenied(guest.post(BASE + survey, null), SurveyDenial.LOGIN_REQUIRED);
        assertThat(rows()).isZero();
    }

    @Test
    void fourDenialsCarryOnlyCodeAndMessage() throws Exception {
        String closed = survey("OPEN", null);
        jdbc.update("update survey set status = 'CLOSED' where public_id = ?", closed);
        String accounts = survey("AUTHENTICATED", null);
        String limited = survey("OPEN", 1);
        Browser guest = new Browser();
        assertThat(guest.pass(limited, YES).statusCode()).isEqualTo(HttpStatus.OK.value());

        assertDenied(guest.post(BASE + UUID.randomUUID().toString().replace("-", ""), null), SurveyDenial.UNPUBLISHED);
        assertDenied(guest.post(BASE + closed, null), SurveyDenial.CLOSED);
        assertDenied(guest.post(BASE + accounts, null), SurveyDenial.LOGIN_REQUIRED);
        assertDenied(guest.post(BASE + limited, null), SurveyDenial.LIMIT_REACHED);
    }

    @Test
    void keyWorksOnlyInItsSessionAndSurvey() throws Exception {
        String first = survey("OPEN", null);
        String second = survey("OPEN", null);
        Browser owner = new Browser();
        Browser stranger = new Browser();
        String key = owner.open(first);

        assertError(stranger.submit(first, key, YES), HttpStatus.GONE, "FORM_EXPIRED");
        assertError(owner.submit(second, key, YES), HttpStatus.GONE, "FORM_EXPIRED");
        assertError(owner.submit(first, "A".repeat(key.length()), YES), HttpStatus.GONE, "FORM_EXPIRED");
        assertError(owner.post(BASE + first + "/submissions", "{\"answers\": []}"), HttpStatus.GONE, "FORM_EXPIRED");
        assertError(owner.post(BASE + first + "/submissions", "{\"key\": \"" + key + "\"}"),
                HttpStatus.BAD_REQUEST, "VALIDATION_ERROR");
        assertError(owner.post(BASE + first + "/submissions", "{not json"), HttpStatus.BAD_REQUEST, "VALIDATION_ERROR");
        assertError(owner.post(BASE + first + "/submissions", "{\"key\": \"" + key + "\", \"answers\": []}"),
                HttpStatus.BAD_REQUEST, "VALIDATION_ERROR");
        assertThat(rows()).isZero();
        assertThat(owner.submit(first, key, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
    }

    @Test
    void accountSwitchAndLogoutDoNotReuseForm() throws Exception {
        String survey = survey("AUTHENTICATED", null);
        Browser member = new Browser();
        member.signIn("first@example.com");
        String key = member.open(survey);
        member.signIn("second@example.com");

        assertError(member.submit(survey, key, YES), HttpStatus.FORBIDDEN, "RESPONDENT_CHANGED");
        String secondKey = member.open(survey);
        assertThat(member.post("/api/auth/logout", null).statusCode()).isEqualTo(HttpStatus.NO_CONTENT.value());
        member.refreshCsrf();
        assertError(member.submit(survey, secondKey, YES), HttpStatus.GONE, "FORM_EXPIRED");
        assertThat(rows()).isZero();
    }

    @Test
    void storedRespondentFollowsAccessModeAndLimitCountsEachRespondent() throws Exception {
        String open = survey("OPEN", 1);
        String accounts = survey("AUTHENTICATED", 1);
        Browser guest = new Browser();
        Browser member = new Browser();
        member.signIn("member@example.com");
        long memberId = jdbc.queryForObject("select id from users where email = ?", Long.class,
                "member@example.com");

        assertThat(guest.pass(open, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertThat(member.pass(open, NO).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertDenied(guest.post(BASE + open, null), SurveyDenial.LIMIT_REACHED);
        assertThat(member.pass(accounts, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        assertDenied(member.post(BASE + accounts, null), SurveyDenial.LIMIT_REACHED);

        List<Map<String, Object>> stored = jdbc.queryForList("select s.respondent_key, s.user_id, s.is_test,"
                + " v.access_mode from submission s join survey v on v.id = s.survey_id order by s.id");
        assertThat(stored).extracting(row -> row.get("access_mode")).containsExactly("OPEN", "OPEN", "AUTHENTICATED");
        assertThat(stored.subList(0, 2)).allSatisfy(row -> {
            assertThat((String) row.get("respondent_key")).matches("browser:[A-Za-z0-9_-]{43}");
            assertThat(row.get("user_id")).isNull();
            assertThat(row.get("is_test")).isEqualTo(false);
        });
        assertThat(stored.get(0).get("respondent_key")).isNotEqualTo(stored.get(1).get("respondent_key"));
        assertThat(stored.get(2)).containsEntry("access_mode", "AUTHENTICATED")
                .containsEntry("respondent_key", "user:" + memberId).containsEntry("user_id", memberId)
                .containsEntry("is_test", false);
    }

    @Test
    void formsAndConfirmationsExpire() throws Exception {
        String survey = survey("OPEN", null);
        Browser guest = new Browser();
        String stale = guest.open(survey);
        String sent = guest.open(survey);
        assertThat(guest.submit(survey, sent, YES).statusCode()).isEqualTo(HttpStatus.OK.value());

        CLOCK.advance(SessionAttempts.FORM_TTL.plusSeconds(1));
        assertError(guest.submit(survey, stale, YES), HttpStatus.GONE, "FORM_EXPIRED");
        assertThat(guest.submit(survey, sent, YES).statusCode()).isEqualTo(HttpStatus.OK.value());
        CLOCK.advance(SessionAttempts.CONFIRMATION_TTL);
        assertError(guest.submit(survey, sent, YES), HttpStatus.GONE, "FORM_EXPIRED");
        assertThat(rows()).isOne();
    }

    @Test
    void concurrentSubmitsOfOneFormSaveOnceAndLastAttemptIsSharedByOneForm() throws Exception {
        String survey = survey("OPEN", null);
        String limited = survey("OPEN", 1);
        Browser guest = new Browser();
        String key = guest.open(survey);
        List<String> forms = new ArrayList<>();
        for (int i = 0; i < PARALLEL; i++) {
            forms.add(guest.open(limited));
        }

        List<CompletableFuture<HttpResponse<String>>> same = new ArrayList<>();
        List<CompletableFuture<HttpResponse<String>>> rival = new ArrayList<>();
        for (int i = 0; i < PARALLEL; i++) {
            same.add(guest.submitAsync(survey, key, YES));
            rival.add(guest.submitAsync(limited, forms.get(i), YES));
        }

        assertThat(same.stream().map(CompletableFuture::join)).allSatisfy(response ->
                assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value()));
        List<HttpResponse<String>> rivals = rival.stream().map(CompletableFuture::join).toList();
        assertThat(rivals).filteredOn(r -> r.statusCode() == HttpStatus.OK.value()).hasSize(1);
        assertThat(rivals).filteredOn(r -> r.statusCode() != HttpStatus.OK.value()).hasSize(PARALLEL - 1)
                .allSatisfy(r -> assertDenied(r, SurveyDenial.LIMIT_REACHED));
        assertThat(rows()).isEqualTo(2);
    }

    @Test
    void onlyExactRespondentRoutesArePublic() throws Exception {
        String survey = survey("OPEN", null);
        long id = jdbc.queryForObject("select id from survey where public_id = ?", Long.class, survey);
        Browser guest = new Browser();

        assertError(guest.get(BASE + survey), HttpStatus.UNAUTHORIZED, "UNAUTHORIZED");
        assertError(guest.post(BASE + survey + "/other", null), HttpStatus.UNAUTHORIZED, "UNAUTHORIZED");
        assertError(guest.post(BASE + survey + "/submissions/x", null), HttpStatus.UNAUTHORIZED, "UNAUTHORIZED");
        assertError(guest.post("/api/surveys/" + id + "/close", null), HttpStatus.UNAUTHORIZED, "UNAUTHORIZED");
        assertError(guest.get("/api/surveys/" + id + "/publication"), HttpStatus.UNAUTHORIZED, "UNAUTHORIZED");
        assertThat(jdbc.queryForObject("select status from survey where id = ?", String.class, id))
                .isEqualTo("PUBLISHED");
    }

    private void assertDenied(HttpResponse<String> response, SurveyDenial denial) {
        assertThat(response.statusCode()).isEqualTo(denial.status().value());
        assertThat(jsonMapper.readValue(response.body(), Map.class))
                .isEqualTo(Map.of("code", denial.code(), "message", denial.message()));
        assertThat(response.body()).doesNotContain(QUESTION, YES, NO, TITLE, AUTHOR, "key", "form");
        System.out.printf("evidence: %s %s%n", response.statusCode(), denial.code());
    }

    private void assertError(HttpResponse<String> response, HttpStatus status, String code) {
        assertThat(response.statusCode()).isEqualTo(status.value());
        assertThat(jsonMapper.readTree(response.body()).get("code").asString()).isEqualTo(code);
        assertThat(response.body()).doesNotContain(QUESTION, YES, NO, TITLE, AUTHOR);
        System.out.printf("evidence: %s %s%n", response.statusCode(), code);
    }

    private long surveyId(String publicId) {
        return jdbc.queryForObject("select id from survey where public_id = ?", Long.class, publicId);
    }

    private int rows() {
        return jdbc.queryForObject("select count(*) from submission", Integer.class);
    }

    private String survey(String mode, Integer limit) {
        String publicId = UUID.randomUUID().toString().replace("-", "");
        long id = jdbc.queryForObject("insert into survey (author_id, title, status, access_mode, attempt_limit,"
                + " public_id) values (?, ?, 'PUBLISHED', ?, ?, ?) returning id", Long.class, author, TITLE, mode,
                limit, publicId);
        long question = jdbc.queryForObject("insert into question (survey_id, position, type, text, required)"
                + " values (?, 1, 'SINGLE_CHOICE', ?, true) returning id", Long.class, id, QUESTION);
        jdbc.update("insert into answer_option (question_id, position, text) values (?, 1, ?), (?, 2, ?)",
                question, YES, question, NO);
        return publicId;
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** Те же {@link SubmissionAttempts}, но с управляемыми часами. */
    @TestConfiguration
    static class Clocks {

        @Bean
        @Primary
        SubmissionAttempts clockedAttempts(SubmissionService service) {
            return new SubmissionAttempts(service, CLOCK);
        }
    }

    private static final class MutableClock extends Clock {

        private volatile Instant now = Instant.now();

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }

    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        Browser() throws IOException, InterruptedException {
            refreshCsrf();
        }

        void refreshCsrf() throws IOException, InterruptedException {
            assertThat(get("/api/auth/csrf").statusCode()).isEqualTo(HttpStatus.NO_CONTENT.value());
        }

        void signIn(String email) throws IOException, InterruptedException {
            String credentials = jsonMapper.writeValueAsString(Map.of("email", email, "password", "secret-password"));
            post("/api/auth/register", credentials);
            assertThat(post("/api/auth/login", credentials).statusCode()).isEqualTo(HttpStatus.OK.value());
        }

        String open(String publicId) throws IOException, InterruptedException {
            HttpResponse<String> opened = post(BASE + publicId, null);
            assertThat(opened.statusCode()).isEqualTo(HttpStatus.OK.value());
            return jsonMapper.readTree(opened.body()).get("key").asString();
        }

        HttpResponse<String> pass(String publicId, String option) throws IOException, InterruptedException {
            return submit(publicId, open(publicId), option);
        }

        HttpResponse<String> submit(String publicId, String key, String option)
                throws IOException, InterruptedException {
            return post(BASE + publicId + "/submissions", body(publicId, key, option));
        }

        CompletableFuture<HttpResponse<String>> submitAsync(String publicId, String key, String option) {
            return client.sendAsync(request(BASE + publicId + "/submissions", body(publicId, key, option), true),
                    HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> get(String path) throws IOException, InterruptedException {
            return client.send(HttpRequest.newBuilder(uri(path)).GET().build(), HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            return client.send(request(path, json, true), HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> postWithoutCsrf(String path) throws IOException, InterruptedException {
            return client.send(request(path, "{}", false), HttpResponse.BodyHandlers.ofString());
        }

        String cookie(String name) {
            return cookies.getCookieStore().get(uri("/")).stream().filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst().orElse(null);
        }

        private String body(String publicId, String key, String option) {
            Map<String, Object> chosen = jdbc.queryForMap("select o.id, o.question_id from answer_option o"
                    + " join question q on q.id = o.question_id join survey s on s.id = q.survey_id"
                    + " where s.public_id = ? and o.text = ?", publicId, option);
            return "{\"key\": \"" + key + "\", \"answers\": [{\"questionId\": " + chosen.get("question_id")
                    + ", \"optionId\": " + chosen.get("id") + "}]}";
        }

        private HttpRequest request(String path, String json, boolean csrf) {
            HttpRequest.Builder builder = HttpRequest.newBuilder(uri(path));
            if (csrf) {
                builder.header("X-XSRF-TOKEN", String.valueOf(cookie("XSRF-TOKEN")));
            }
            if (json == null) {
                return builder.POST(HttpRequest.BodyPublishers.noBody()).build();
            }
            return builder.header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(json)).build();
        }
    }
}
