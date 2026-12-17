package io.github.eegov.surveys.survey;

import static java.net.HttpURLConnection.HTTP_BAD_REQUEST;
import static java.net.HttpURLConnection.HTTP_CONFLICT;
import static java.net.HttpURLConnection.HTTP_CREATED;
import static java.net.HttpURLConnection.HTTP_FORBIDDEN;
import static java.net.HttpURLConnection.HTTP_NOT_FOUND;
import static java.net.HttpURLConnection.HTTP_NO_CONTENT;
import static java.net.HttpURLConnection.HTTP_OK;
import static java.net.HttpURLConnection.HTTP_UNAUTHORIZED;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.common.ErrorResponse;
import io.github.eegov.surveys.submission.Submission;
import io.github.eegov.surveys.submission.SubmissionRepository;
import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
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
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

/**
 * Интеграционные тесты публикации опроса, выдачи ссылки, закрытия, повторного открытия,
 * внутреннего поиска по публичному идентификатору, изоляции авторов, CSRF и конкурентных переходов
 * на настоящем PostgreSQL с Flyway и реальным HTTP-стеком Spring Security.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SurveyPublicationIT {

    private static final String AUTHOR_A = "author-a@example.com";
    private static final String AUTHOR_B = "author-b@example.com";
    private static final String PASSWORD = "secret-password";
    private static final String CSRF_MESSAGE = "Сессия устарела. Обновите страницу и повторите действие";
    private static final long UNKNOWN_SURVEY_ID = 999_999L;
    private static final int EXPECTED_PUBLIC_ID_LENGTH = 22;
    private static final int CONCURRENT_TIMEOUT_SECONDS = 15;
    private static final int LOCK_WAIT_MILLIS = 150;

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private UserRepository users;

    @Autowired
    private SurveyRepository surveys;

    @Autowired
    private QuestionRepository questions;

    @Autowired
    private AnswerOptionRepository options;

    @Autowired
    private SubmissionRepository submissions;

    @Autowired
    private SurveyPublicationService publicationService;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @BeforeEach
    void clearDatabase() {
        jdbcTemplate.update("delete from users");
    }

    @Test
    void authorPublishesClosesAndReopensSurveyWithStableRelativeLink() throws Exception {
        Browser author = registeredAndLoggedIn(AUTHOR_A);
        Long surveyId = createDraft(AUTHOR_A, "Пульс команды", "Еженедельный опрос");

        HttpResponse<String> initial = author.get("/api/surveys/" + surveyId + "/publication");
        assertThat(initial.statusCode()).isEqualTo(HTTP_OK);
        assertThat(read(initial, SurveyPublication.class))
                .isEqualTo(new SurveyPublication(surveyId, SurveyStatus.DRAFT, null, null));

        HttpResponse<String> publishedResponse = author.post("/api/surveys/" + surveyId + "/publish");
        assertThat(publishedResponse.statusCode()).isEqualTo(HTTP_OK);
        SurveyPublication published = read(publishedResponse, SurveyPublication.class);
        assertThat(published.surveyId()).isEqualTo(surveyId);
        assertThat(published.status()).isEqualTo(SurveyStatus.PUBLISHED);
        assertThat(published.publicId())
                .hasSize(EXPECTED_PUBLIC_ID_LENGTH)
                .isNotEqualTo(String.valueOf(surveyId));
        assertThat(SurveyPublicationService.isValidPublicIdFormat(published.publicId())).isTrue();
        assertThat(published.publicPath())
                .isEqualTo("/s/" + published.publicId())
                .doesNotContain("localhost")
                .doesNotContain("http://")
                .doesNotContain("https://");

        HttpResponse<String> fetched = author.get("/api/surveys/" + surveyId + "/publication");
        assertThat(read(fetched, SurveyPublication.class)).isEqualTo(published);

        HttpResponse<String> closedResponse = author.post("/api/surveys/" + surveyId + "/close");
        assertThat(closedResponse.statusCode()).isEqualTo(HTTP_OK);
        SurveyPublication closed = read(closedResponse, SurveyPublication.class);
        assertThat(closed).isEqualTo(new SurveyPublication(
                surveyId, SurveyStatus.CLOSED, published.publicId(), published.publicPath()));

        HttpResponse<String> reopenedResponse = author.post("/api/surveys/" + surveyId + "/reopen");
        assertThat(reopenedResponse.statusCode()).isEqualTo(HTTP_OK);
        SurveyPublication reopened = read(reopenedResponse, SurveyPublication.class);
        assertThat(reopened).isEqualTo(published);

        // Повторный цикл закрытия и открытия сохраняет тот же идентификатор.
        SurveyPublication closedAgain = read(author.post("/api/surveys/" + surveyId + "/close"),
                SurveyPublication.class);
        assertThat(closedAgain.publicId()).isEqualTo(published.publicId());
    }

    @Test
    void differentSurveysReceiveDistinctUnpredictableLinksAndEmptyDraftCanPublish() throws Exception {
        Browser author = registeredAndLoggedIn(AUTHOR_A);
        Long firstId = createDraft(AUTHOR_A, "Одинаковое название", null);
        Long secondId = createDraft(AUTHOR_A, "Одинаковое название", null);

        SurveyPublication first = read(author.post("/api/surveys/" + firstId + "/publish"), SurveyPublication.class);
        SurveyPublication second = read(author.post("/api/surveys/" + secondId + "/publish"), SurveyPublication.class);

        assertThat(first.publicId()).isNotBlank().isNotEqualTo(second.publicId());
        assertThat(first.publicPath()).isNotEqualTo(second.publicPath());
        assertThat(questions.findAll()).isEmpty();
    }

    @Test
    void surveyWithNonTestSubmissionCanStillBeClosedAndReopened() throws Exception {
        Browser author = registeredAndLoggedIn(AUTHOR_A);
        Long surveyId = createDraft(AUTHOR_A, "Опрос с ответом", "Описание");
        SurveyPublication published = read(author.post("/api/surveys/" + surveyId + "/publish"),
                SurveyPublication.class);

        Survey entity = surveys.findById(surveyId).orElseThrow();
        submissions.saveAndFlush(new Submission(entity, "guest-cookie-1", null, false));

        SurveyPublication closed = read(author.post("/api/surveys/" + surveyId + "/close"), SurveyPublication.class);
        assertThat(closed.status()).isEqualTo(SurveyStatus.CLOSED);
        assertThat(closed.publicId()).isEqualTo(published.publicId());

        SurveyPublication reopened = read(author.post("/api/surveys/" + surveyId + "/reopen"),
                SurveyPublication.class);
        assertThat(reopened.status()).isEqualTo(SurveyStatus.PUBLISHED);
        assertThat(reopened.publicId()).isEqualTo(published.publicId());
    }

    @Test
    void guestCannotAccessAnyAuthorPublicationOperation() throws Exception {
        registeredAndLoggedIn(AUTHOR_A);
        Long surveyId = createDraft(AUTHOR_A, "Приватный черновик", null);

        Browser guest = new Browser();
        guest.fetchCsrfToken();

        assertError(guest.get("/api/surveys/" + surveyId + "/publication"),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", "Требуется вход в систему");
        assertError(guest.post("/api/surveys/" + surveyId + "/publish"),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", "Требуется вход в систему");
        assertError(guest.post("/api/surveys/" + surveyId + "/close"),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", "Требуется вход в систему");
        assertError(guest.post("/api/surveys/" + surveyId + "/reopen"),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", "Требуется вход в систему");

        Survey persisted = surveys.findById(surveyId).orElseThrow();
        assertThat(persisted.getStatus()).isEqualTo(SurveyStatus.DRAFT);
        assertThat(persisted.getPublicId()).isNull();
    }

    @Test
    void mutatingOperationsWithoutValidCsrfAreRejected() throws Exception {
        Browser author = registeredAndLoggedIn(AUTHOR_A);
        Long surveyId = createDraft(AUTHOR_A, "Опрос с CSRF", null);

        assertError(author.postWithToken("/api/surveys/" + surveyId + "/publish", null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(author.postWithToken("/api/surveys/" + surveyId + "/publish", "forged-token"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertThat(surveys.findById(surveyId).orElseThrow().getStatus()).isEqualTo(SurveyStatus.DRAFT);

        SurveyPublication published = read(author.post("/api/surveys/" + surveyId + "/publish"),
                SurveyPublication.class);
        assertError(author.postWithToken("/api/surveys/" + surveyId + "/close", null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertThat(surveys.findById(surveyId).orElseThrow().getStatus()).isEqualTo(SurveyStatus.PUBLISHED);

        assertThat(author.post("/api/surveys/" + surveyId + "/close").statusCode()).isEqualTo(HTTP_OK);
        assertError(author.postWithToken("/api/surveys/" + surveyId + "/reopen", "wrong"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertThat(surveys.findById(surveyId).orElseThrow().getStatus()).isEqualTo(SurveyStatus.CLOSED);
        assertThat(surveys.findById(surveyId).orElseThrow().getPublicId()).isEqualTo(published.publicId());
    }

    @Test
    void foreignSurveyAndUnknownSurveyReturnIdenticalNotFoundWithoutLeakingData() throws Exception {
        Browser authorA = registeredAndLoggedIn(AUTHOR_A);
        Browser authorB = registeredAndLoggedIn(AUTHOR_B);
        Long draftId = createDraft(AUTHOR_A, "Черновик A", null);
        Long publishedId = createDraft(AUTHOR_A, "Опубликованный A", null);
        Long closedId = createDraft(AUTHOR_A, "Закрытый A", null);

        SurveyPublication published = read(authorA.post("/api/surveys/" + publishedId + "/publish"),
                SurveyPublication.class);
        authorA.post("/api/surveys/" + closedId + "/publish");
        SurveyPublication closed = read(authorA.post("/api/surveys/" + closedId + "/close"),
                SurveyPublication.class);

        for (Long targetId : List.of(draftId, publishedId, closedId, UNKNOWN_SURVEY_ID)) {
            assertError(authorB.get("/api/surveys/" + targetId + "/publication"),
                    HTTP_NOT_FOUND, "SURVEY_NOT_FOUND", "Опрос не найден");
            assertError(authorB.post("/api/surveys/" + targetId + "/publish"),
                    HTTP_NOT_FOUND, "SURVEY_NOT_FOUND", "Опрос не найден");
            assertError(authorB.post("/api/surveys/" + targetId + "/close"),
                    HTTP_NOT_FOUND, "SURVEY_NOT_FOUND", "Опрос не найден");
            assertError(authorB.post("/api/surveys/" + targetId + "/reopen"),
                    HTTP_NOT_FOUND, "SURVEY_NOT_FOUND", "Опрос не найден");
        }

        assertError(authorB.get("/api/surveys/not-a-number/publication"),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Некорректный идентификатор опроса");

        assertThat(surveys.findById(draftId).orElseThrow().getStatus()).isEqualTo(SurveyStatus.DRAFT);
        assertThat(surveys.findById(publishedId).orElseThrow().getPublicId()).isEqualTo(published.publicId());
        assertThat(surveys.findById(closedId).orElseThrow().getPublicId()).isEqualTo(closed.publicId());
    }

    @Test
    void invalidStateTransitionsReturnConflictAndPreserveState() throws Exception {
        Browser author = registeredAndLoggedIn(AUTHOR_A);
        Long surveyId = createDraft(AUTHOR_A, "Переходы", null);

        assertError(author.post("/api/surveys/" + surveyId + "/close"),
                HTTP_CONFLICT, "INVALID_SURVEY_STATE", "Нельзя закрыть неопубликованный опрос");
        assertError(author.post("/api/surveys/" + surveyId + "/reopen"),
                HTTP_CONFLICT, "INVALID_SURVEY_STATE", "Нельзя повторно открыть неопубликованный опрос");

        SurveyPublication published = read(author.post("/api/surveys/" + surveyId + "/publish"),
                SurveyPublication.class);
        assertError(author.post("/api/surveys/" + surveyId + "/publish"),
                HTTP_CONFLICT, "INVALID_SURVEY_STATE", "Опрос уже опубликован");
        assertError(author.post("/api/surveys/" + surveyId + "/reopen"),
                HTTP_CONFLICT, "INVALID_SURVEY_STATE", "Приём ответов уже открыт");
        assertThat(surveys.findById(surveyId).orElseThrow().getPublicId()).isEqualTo(published.publicId());

        author.post("/api/surveys/" + surveyId + "/close");
        assertError(author.post("/api/surveys/" + surveyId + "/publish"),
                HTTP_CONFLICT, "INVALID_SURVEY_STATE",
                "Закрытый опрос нельзя опубликовать заново; откройте приём ответов повторно");
        assertError(author.post("/api/surveys/" + surveyId + "/close"),
                HTTP_CONFLICT, "INVALID_SURVEY_STATE", "Приём ответов уже закрыт");
        assertThat(surveys.findById(surveyId).orElseThrow().getPublicId()).isEqualTo(published.publicId());
    }

    @Test
    void internalPublicLookupFindsPublishedAndClosedWithoutDraftsQuestionsOrAuthorData() throws Exception {
        Browser author = registeredAndLoggedIn(AUTHOR_A);
        Long draftId = createDraft(AUTHOR_A, "Только черновик", "Скрыт");
        Long surveyId = createDraft(AUTHOR_A, "Анкета", "Описание анкеты");
        Survey entity = surveys.findById(surveyId).orElseThrow();
        entity.setAccessMode(AccessMode.AUTHENTICATED);
        entity.setAttemptLimit(2);
        surveys.saveAndFlush(entity);
        Question question = questions.save(new Question(entity, 1, QuestionType.SINGLE_CHOICE, "Секретный вопрос?"));
        options.saveAndFlush(new AnswerOption(question, 1, "Да"));

        assertThat(publicationService.findByPublicId(String.valueOf(draftId))).isEmpty();
        assertThat(publicationService.findByPublicId("UnknownValidPublicId12")).isEmpty();
        assertThat(publicationService.findByPublicId("bad/format")).isEmpty();

        SurveyPublication published = read(author.post("/api/surveys/" + surveyId + "/publish"),
                SurveyPublication.class);
        Optional<PublicSurveyRef> foundPublished = publicationService.findByPublicId(published.publicId());
        assertThat(foundPublished).contains(new PublicSurveyRef(
                surveyId, published.publicId(), "Анкета", "Описание анкеты",
                SurveyStatus.PUBLISHED, AccessMode.AUTHENTICATED, 2));

        author.post("/api/surveys/" + surveyId + "/close");
        Optional<PublicSurveyRef> foundClosed = publicationService.findByPublicId(published.publicId());
        assertThat(foundClosed).contains(new PublicSurveyRef(
                surveyId, published.publicId(), "Анкета", "Описание анкеты",
                SurveyStatus.CLOSED, AccessMode.AUTHENTICATED, 2));

        author.post("/api/surveys/" + surveyId + "/reopen");
        assertThat(publicationService.findByPublicId(published.publicId()))
                .map(PublicSurveyRef::status).contains(SurveyStatus.PUBLISHED);
    }

    @Test
    void concurrentTransitionsAllowExactlyOneWinnerAndKeepPublicIdConsistent() throws Exception {
        Browser firstClient = registeredAndLoggedIn(AUTHOR_A);
        Browser secondClient = loggedIn(AUTHOR_A);
        Long surveyId = createDraft(AUTHOR_A, "Конкурентный опрос", null);

        List<HttpResponse<String>> publishRace = racePost(firstClient, secondClient,
                "/api/surveys/" + surveyId + "/publish");
        assertExactlyOneOkAndOneConflict(publishRace);
        SurveyPublication winner = publishRace.stream()
                .filter(response -> response.statusCode() == HTTP_OK)
                .map(response -> read(response, SurveyPublication.class))
                .findFirst().orElseThrow();
        assertThat(surveys.findById(surveyId).orElseThrow().getPublicId()).isEqualTo(winner.publicId());

        List<HttpResponse<String>> closeRace = racePost(firstClient, secondClient,
                "/api/surveys/" + surveyId + "/close");
        assertExactlyOneOkAndOneConflict(closeRace);
        assertThat(surveys.findById(surveyId).orElseThrow().getStatus()).isEqualTo(SurveyStatus.CLOSED);
        assertThat(surveys.findById(surveyId).orElseThrow().getPublicId()).isEqualTo(winner.publicId());

        List<HttpResponse<String>> reopenRace = racePost(firstClient, secondClient,
                "/api/surveys/" + surveyId + "/reopen");
        assertExactlyOneOkAndOneConflict(reopenRace);
        assertThat(surveys.findById(surveyId).orElseThrow().getStatus()).isEqualTo(SurveyStatus.PUBLISHED);
        assertThat(surveys.findById(surveyId).orElseThrow().getPublicId()).isEqualTo(winner.publicId());
    }

    @Test
    void surveyDeletedWhileWaitingForLockIsReportedAsNotFound() throws Exception {
        registeredAndLoggedIn(AUTHOR_A);
        User author = users.findByLogin(AUTHOR_A).orElseThrow();
        Long surveyId = createDraft(AUTHOR_A, "Удаляется параллельно", null);
        CountDownLatch lockAcquired = new CountDownLatch(1);
        CountDownLatch releaseDelete = new CountDownLatch(1);

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> deleter = pool.submit(() -> new TransactionTemplate(transactionManager).executeWithoutResult(
                    tx -> {
                        jdbcTemplate.queryForObject("select id from survey where id = ? for update",
                                Long.class, surveyId);
                        lockAcquired.countDown();
                        awaitLatch(releaseDelete);
                        jdbcTemplate.update("delete from survey where id = ?", surveyId);
                    }));

            assertThat(lockAcquired.await(CONCURRENT_TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
            Future<?> publisher = pool.submit(() -> publicationService.publish(author.getId(), surveyId));
            Thread.sleep(LOCK_WAIT_MILLIS);
            releaseDelete.countDown();

            deleter.get(CONCURRENT_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            assertThatThrownBy(() -> publisher.get(CONCURRENT_TIMEOUT_SECONDS, TimeUnit.SECONDS))
                    .hasCauseInstanceOf(SurveyPublicationNotFoundException.class);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void legacyPublishedRowWithoutPublicIdGetsStablePublicIdOnCloseAndReopen() throws Exception {
        Browser author = registeredAndLoggedIn(AUTHOR_A);
        User owner = users.findByLogin(AUTHOR_A).orElseThrow();
        Survey legacy = new Survey(owner, "Опубликован без ссылки");
        legacy.setStatus(SurveyStatus.PUBLISHED);
        Long surveyId = surveys.saveAndFlush(legacy).getId();

        SurveyPublication closed = read(author.post("/api/surveys/" + surveyId + "/close"), SurveyPublication.class);
        assertThat(closed.status()).isEqualTo(SurveyStatus.CLOSED);
        assertThat(SurveyPublicationService.isValidPublicIdFormat(closed.publicId())).isTrue();

        SurveyPublication reopened = read(author.post("/api/surveys/" + surveyId + "/reopen"),
                SurveyPublication.class);
        assertThat(reopened.status()).isEqualTo(SurveyStatus.PUBLISHED);
        assertThat(reopened.publicId()).isEqualTo(closed.publicId());
    }

    private List<HttpResponse<String>> racePost(Browser first, Browser second, String path) throws Exception {
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch go = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<HttpResponse<String>> firstCall = pool.submit(() -> {
                ready.countDown();
                awaitLatch(go);
                return first.post(path);
            });
            Future<HttpResponse<String>> secondCall = pool.submit(() -> {
                ready.countDown();
                awaitLatch(go);
                return second.post(path);
            });
            assertThat(ready.await(CONCURRENT_TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
            go.countDown();
            return List.of(
                    firstCall.get(CONCURRENT_TIMEOUT_SECONDS, TimeUnit.SECONDS),
                    secondCall.get(CONCURRENT_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        } finally {
            pool.shutdownNow();
        }
    }

    private void assertExactlyOneOkAndOneConflict(List<HttpResponse<String>> responses) {
        assertThat(responses).extracting(HttpResponse::statusCode)
                .containsExactlyInAnyOrder(HTTP_OK, HTTP_CONFLICT);
    }

    private void awaitLatch(CountDownLatch latch) {
        try {
            assertThat(latch.await(CONCURRENT_TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }

    private Long createDraft(String authorLogin, String title, String description) {
        User author = users.findByLogin(authorLogin).orElseThrow();
        Survey survey = new Survey(author, title);
        survey.setDescription(description);
        return surveys.saveAndFlush(survey).getId();
    }

    private Browser registeredAndLoggedIn(String login) throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        assertThat(browser.postJson("/api/auth/register", credentials(login, PASSWORD)).statusCode())
                .isEqualTo(HTTP_CREATED);
        assertThat(browser.postJson("/api/auth/login", credentials(login, PASSWORD)).statusCode())
                .isEqualTo(HTTP_OK);
        return browser;
    }

    private Browser loggedIn(String login) throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        assertThat(browser.postJson("/api/auth/login", credentials(login, PASSWORD)).statusCode())
                .isEqualTo(HTTP_OK);
        return browser;
    }

    private void assertError(HttpResponse<String> response, int status, String code, String message) {
        assertThat(response.statusCode()).isEqualTo(status);
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                type -> assertThat(type).startsWith("application/json"));
        assertThat(read(response, ErrorResponse.class)).isEqualTo(new ErrorResponse(code, message));
    }

    private <T> T read(HttpResponse<String> response, Class<T> type) {
        return jsonMapper.readValue(response.body(), type);
    }

    private String credentials(String login, String password) {
        return jsonMapper.writeValueAsString(Map.of("login", login, "password", password));
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** HTTP-клиент с cookie и CSRF-заголовком, как браузер с клиентским приложением. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        void fetchCsrfToken() throws IOException, InterruptedException {
            assertThat(get("/api/auth/csrf").statusCode()).isEqualTo(HTTP_NO_CONTENT);
        }

        HttpResponse<String> get(String path) throws IOException, InterruptedException {
            return client.send(HttpRequest.newBuilder(uri(path)).GET().build(), HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> post(String path) throws IOException, InterruptedException {
            return postWithToken(path, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> postWithToken(String path, String csrfToken) throws IOException, InterruptedException {
            HttpRequest.Builder request = HttpRequest.newBuilder(uri(path))
                    .POST(HttpRequest.BodyPublishers.noBody());
            if (csrfToken != null) {
                request.header("X-XSRF-TOKEN", csrfToken);
            }
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> postJson(String path, String json) throws IOException, InterruptedException {
            HttpRequest.Builder request = HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .header("X-XSRF-TOKEN", cookie("XSRF-TOKEN"))
                    .POST(HttpRequest.BodyPublishers.ofString(json));
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }

        String cookie(String name) {
            List<HttpCookie> stored = cookies.getCookieStore().get(uri("/"));
            return stored.stream().filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst().orElse(null);
        }
    }
}
