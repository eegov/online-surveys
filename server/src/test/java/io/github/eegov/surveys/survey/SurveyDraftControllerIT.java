package io.github.eegov.surveys.survey;

import static java.net.HttpURLConnection.HTTP_BAD_REQUEST;
import static java.net.HttpURLConnection.HTTP_CONFLICT;
import static java.net.HttpURLConnection.HTTP_CREATED;
import static java.net.HttpURLConnection.HTTP_FORBIDDEN;
import static java.net.HttpURLConnection.HTTP_NOT_FOUND;
import static java.net.HttpURLConnection.HTTP_NO_CONTENT;
import static java.net.HttpURLConnection.HTTP_OK;
import static java.net.HttpURLConnection.HTTP_PRECON_FAILED;
import static java.net.HttpURLConnection.HTTP_UNAUTHORIZED;
import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.common.ErrorResponse;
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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

/**
 * Интеграционные HTTP-тесты CRUD черновиков опроса: реальный PostgreSQL, сессия {@code AuthUser},
 * CSRF, изоляция двух авторов и гостя, проверка неверных полей, нечерновиков и сохранности данных при отказе.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SurveyDraftControllerIT {

    private static final String ALICE = "alice@example.com";
    private static final String BOB = "bob@example.com";
    private static final String PASSWORD = "secret-password";
    private static final String EMOJI = "\uD83D\uDE00";
    private static final String CSRF_MESSAGE = "Сессия устарела. Обновите страницу и повторите действие";
    private static final String UNAUTHORIZED_MESSAGE = "Требуется вход в систему";
    private static final String NOT_FOUND_MESSAGE = "Опрос не найден";
    private static final String NOT_DRAFT_MESSAGE = "Удалять можно только черновики";
    private static final String BAD_REQUEST_MESSAGE = "Некорректный формат запроса";
    private static final long UNKNOWN_SURVEY_ID = 999_999L;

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

    @BeforeEach
    void clearDatabase() {
        jdbcTemplate.update("delete from users");
    }

    @Test
    void authorCreatesReadsUpdatesClearsDescriptionAndDeletesDraft() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);

        HttpResponse<String> createdResponse = alice.post("/api/surveys",
                draftBody("  Отзыв о курсе  ", "Анонимно"));
        assertThat(createdResponse.statusCode()).isEqualTo(HTTP_CREATED);
        SurveyDraft created = read(createdResponse, SurveyDraft.class);
        assertThat(created.id()).isPositive();
        assertThat(created.title()).isEqualTo("Отзыв о курсе");
        assertThat(created.description()).isEqualTo("Анонимно");
        assertThat(created.createdAt()).isNotNull();
        assertThat(created.accessMode()).isEqualTo(AccessMode.OPEN);

        HttpResponse<String> loadedResponse = alice.get("/api/surveys/" + created.id());
        assertThat(loadedResponse.statusCode()).isEqualTo(HTTP_OK);
        assertThat(read(loadedResponse, SurveyDraft.class)).isEqualTo(created);

        HttpResponse<String> updatedResponse = alice.patch("/api/surveys/" + created.id(),
                draftBody("Новое название", "Новое описание"));
        assertThat(updatedResponse.statusCode()).isEqualTo(HTTP_OK);
        SurveyDraft updated = read(updatedResponse, SurveyDraft.class);
        assertThat(updated.id()).isEqualTo(created.id());
        assertThat(updated.title()).isEqualTo("Новое название");
        assertThat(updated.description()).isEqualTo("Новое описание");
        assertThat(read(alice.get("/api/surveys/" + created.id()), SurveyDraft.class)).isEqualTo(updated);

        String maxEmojiTitle = EMOJI.repeat(SurveyDraftService.TITLE_MAX_LENGTH);
        HttpResponse<String> clearedResponse = alice.patch("/api/surveys/" + created.id(),
                draftBody("\u00A0 " + maxEmojiTitle + "\u202F", null));
        assertThat(clearedResponse.statusCode()).isEqualTo(HTTP_OK);
        SurveyDraft cleared = read(clearedResponse, SurveyDraft.class);
        assertThat(cleared.title()).isEqualTo(maxEmojiTitle);
        assertThat(cleared.description()).isNull();

        Survey persisted = surveys.findById(created.id()).orElseThrow();
        Question question = questions.save(new Question(persisted, 1, QuestionType.SINGLE_CHOICE, "Вопрос"));
        options.saveAndFlush(new AnswerOption(question, 1, "Да"));

        HttpResponse<String> deletedResponse = alice.delete("/api/surveys/" + created.id());
        assertThat(deletedResponse.statusCode()).isEqualTo(HTTP_NO_CONTENT);
        assertThat(deletedResponse.body()).isEmpty();
        assertThat(count("select count(*) from survey")).isZero();
        assertThat(count("select count(*) from question")).isZero();
        assertThat(count("select count(*) from answer_option")).isZero();
        assertError(alice.get("/api/surveys/" + created.id()), HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
    }

    @Test
    void authorIdInRequestBodyIsIgnoredAndTakenFromSession() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        registeredAndLoggedIn(BOB);
        Long aliceId = users.findByEmail(ALICE).orElseThrow().getId();
        Long bobId = users.findByEmail(BOB).orElseThrow().getId();

        String spoofedCreate = jsonMapper.writeValueAsString(
                Map.of("title", "Опрос Алисы", "description", "Текст", "authorId", bobId));
        HttpResponse<String> createdResponse = alice.post("/api/surveys", spoofedCreate);
        assertThat(createdResponse.statusCode()).isEqualTo(HTTP_CREATED);
        SurveyDraft created = read(createdResponse, SurveyDraft.class);
        assertThat(jdbcTemplate.queryForObject("select author_id from survey where id = ?", Long.class, created.id()))
                .isEqualTo(aliceId);

        String spoofedPatch = jsonMapper.writeValueAsString(
                Map.of("title", "Обновлённый", "description", "Описание", "authorId", bobId));
        assertThat(alice.patch("/api/surveys/" + created.id(), spoofedPatch).statusCode()).isEqualTo(HTTP_OK);
        assertThat(jdbcTemplate.queryForObject("select author_id from survey where id = ?", Long.class, created.id()))
                .isEqualTo(aliceId);
    }

    @Test
    void guestCannotCallDraftEndpointsAndDataRemainsIntact() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        SurveyDraft draft = read(alice.post("/api/surveys", draftBody("Исходный", "Описание")), SurveyDraft.class);

        Browser guest = new Browser();
        guest.fetchCsrfToken();

        assertError(guest.get("/api/surveys"), HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.post("/api/surveys", draftBody("От гостя", null)),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.get("/api/surveys/" + draft.id()),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.patch("/api/surveys/" + draft.id(), draftBody("Взлом", null)),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.delete("/api/surveys/" + draft.id()),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);

        assertThat(count("select count(*) from survey")).isOne();
        assertThat(read(alice.get("/api/surveys/" + draft.id()), SurveyDraft.class)).isEqualTo(draft);
    }

    @Test
    void mutatingDraftEndpointsRejectMissingOrInvalidCsrfAndKeepDataIntact() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        SurveyDraft draft = read(alice.post("/api/surveys", draftBody("Исходный", "Описание")), SurveyDraft.class);

        assertError(alice.postWithToken("/api/surveys", draftBody("Без CSRF", null), null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.postWithToken("/api/surveys", draftBody("Подделка", null), "forged-token"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.patchWithToken("/api/surveys/" + draft.id(), draftBody("Изменено", null), null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.patchWithToken("/api/surveys/" + draft.id(), draftBody("Изменено", null), "forged-token"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.deleteWithToken("/api/surveys/" + draft.id(), null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.deleteWithToken("/api/surveys/" + draft.id(), "forged-token"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);

        assertThat(count("select count(*) from survey")).isOne();
        assertThat(read(alice.get("/api/surveys/" + draft.id()), SurveyDraft.class)).isEqualTo(draft);
    }

    @Test
    void foreignAndMissingSurveysReturnIdenticalNotFoundWithoutChangingData() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Browser bob = registeredAndLoggedIn(BOB);
        SurveyDraft aliceDraft = read(alice.post("/api/surveys", draftBody("Черновик Алисы", "Секрет")),
                SurveyDraft.class);
        Long publishedId = createSurveyWithStatus(ALICE, "Опубликованный Алисы", SurveyStatus.PUBLISHED);
        Long closedId = createSurveyWithStatus(ALICE, "Закрытый Алисы", SurveyStatus.CLOSED);

        for (Long targetId : List.of(aliceDraft.id(), publishedId, closedId, UNKNOWN_SURVEY_ID)) {
            assertError(bob.get("/api/surveys/" + targetId), HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
            assertError(bob.patch("/api/surveys/" + targetId, draftBody("Чужая правка", null)),
                    HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
            assertError(bob.delete("/api/surveys/" + targetId), HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        }

        assertThat(read(alice.get("/api/surveys/" + aliceDraft.id()), SurveyDraft.class)).isEqualTo(aliceDraft);
        assertThat(surveys.findById(publishedId).orElseThrow().getTitle()).isEqualTo("Опубликованный Алисы");
        assertThat(surveys.findById(closedId).orElseThrow().getTitle()).isEqualTo("Закрытый Алисы");
    }

    @Test
    void invalidPayloadAndMalformedRequestsReturnBadRequestAndKeepDataIntact() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        SurveyDraft draft = read(alice.post("/api/surveys", draftBody("Сохраняется", "Описание")), SurveyDraft.class);
        String tooLong = EMOJI.repeat(SurveyDraftService.TITLE_MAX_LENGTH) + "я";

        assertError(alice.post("/api/surveys", draftBody("   ", null)),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите название опроса");
        assertError(alice.post("/api/surveys", draftBody("\u00A0\u202F", null)),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите название опроса");
        assertError(alice.post("/api/surveys", draftBody(null, "Описание")),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите название опроса");
        assertError(alice.post("/api/surveys", draftBody(tooLong, null)),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Название опроса должно быть не длиннее 200 символов");
        assertError(alice.post("/api/surveys", "{\"title\":"),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);
        assertError(alice.post("/api/surveys", ""),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);

        assertError(alice.patch("/api/surveys/" + draft.id(), draftBody("", "Новое")),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите название опроса");
        assertError(alice.patch("/api/surveys/" + draft.id(), draftBody(tooLong, "Новое")),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Название опроса должно быть не длиннее 200 символов");
        assertError(alice.patch("/api/surveys/" + draft.id(), "{\"title\":"),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);

        assertError(alice.get("/api/surveys/not-a-number"),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);
        assertError(alice.patch("/api/surveys/not-a-number", draftBody("Опрос", null)),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);
        assertError(alice.delete("/api/surveys/not-a-number"),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);

        assertThat(count("select count(*) from survey")).isOne();
        assertThat(read(alice.get("/api/surveys/" + draft.id()), SurveyDraft.class)).isEqualTo(draft);
    }

    @Test
    void limitCanBeSetPreservedAndExplicitlyCleared() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        String body = """
                {"title":"Опрос","accessMode":"AUTHENTICATED","attemptLimit":2}
                """;
        SurveyDraft draft = read(alice.post("/api/surveys", body), SurveyDraft.class);
        assertThat(draft.attemptLimit()).isEqualTo(2);
        String url = "/api/surveys/" + draft.id();
        assertThat(read(alice.patch(url, draftBody("Новое", null)), SurveyDraft.class).attemptLimit()).isEqualTo(2);
        for (String invalid : List.of("0", "-1", "1.5", "2147483648", "\"2\"", "false")) {
            assertThat(alice.patch(url, body.replace(":2", ":" + invalid)).statusCode()).isEqualTo(HTTP_BAD_REQUEST);
        }
        assertError(alice.patch(url, body.replace(":2", ":0")), HTTP_BAD_REQUEST, "VALIDATION_ERROR",
                "Лимит должен быть положительным");
        assertThat(read(alice.get(url), SurveyDraft.class).attemptLimit()).isEqualTo(2);
        for (int limit : List.of(1, Integer.MAX_VALUE)) {
            String patch = "{\"title\":\"Лимит\",\"attemptLimit\":" + limit + "}";
            assertThat(read(alice.patch(url, patch), SurveyDraft.class).attemptLimit()).isEqualTo(limit);
            assertThat(surveys.findById(draft.id()).orElseThrow().getAttemptLimit()).isEqualTo(limit);
        }
        assertThat(alice.patch(url, "{\"title\":\"Снято\",\"attemptLimit\":null}").statusCode()).isEqualTo(HTTP_OK);
        SurveyDraft saved = read(alice.get(url), SurveyDraft.class);
        assertThat(saved.attemptLimit()).isNull();
        assertThat(saved.accessMode()).isEqualTo(AccessMode.AUTHENTICATED);
    }

    @Test
    void accessModeSurvivesLegacyPatchAndRejectsUnknownValues() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        String restricted = """
                {"title":"Опрос","accessMode":"AUTHENTICATED"}
                """;
        SurveyDraft draft = read(alice.post("/api/surveys", restricted), SurveyDraft.class);
        assertThat(draft.accessMode()).isEqualTo(AccessMode.AUTHENTICATED);
        String url = "/api/surveys/" + draft.id();
        assertThat(read(alice.patch(url, draftBody("Новое", null)), SurveyDraft.class).accessMode())
                .isEqualTo(AccessMode.AUTHENTICATED);
        assertError(alice.patch(url, restricted.replace("AUTHENTICATED", "UNKNOWN")),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Неизвестный режим доступа");
        SurveyDraft loaded = read(alice.get(url), SurveyDraft.class);
        assertThat(loaded.title()).isEqualTo("Новое");
        assertThat(loaded.accessMode()).isEqualTo(AccessMode.AUTHENTICATED);
        assertThat(read(alice.patch(url, restricted.replace("AUTHENTICATED", "OPEN")), SurveyDraft.class)
                .accessMode()).isEqualTo(AccessMode.OPEN);
        assertThat(surveys.findById(draft.id()).orElseThrow().getAccessMode()).isEqualTo(AccessMode.OPEN);
    }

    @Test
    void publishedAndClosedSurveysEditTitleAndDescriptionButAreNotDeleted() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        for (SurveyStatus status : new SurveyStatus[] {SurveyStatus.PUBLISHED, SurveyStatus.CLOSED}) {
            Long id = createSurveyWithStatus(ALICE, "Не черновик " + status, status);
            Survey before = surveys.findById(id).orElseThrow();

            SurveyDraft read = read(alice.get("/api/surveys/" + id), SurveyDraft.class);
            assertThat(read.title()).isEqualTo("Не черновик " + status);
            HttpResponse<String> patched = alice.patch("/api/surveys/" + id, draftBody("Изменено", "Новое"));
            assertThat(patched.statusCode()).isEqualTo(HTTP_OK);
            SurveyDraft updated = read(patched, SurveyDraft.class);
            assertThat(updated).isEqualTo(new SurveyDraft(id, "Изменено", "Новое", read.createdAt(),
                    read.accessMode(), read.attemptLimit()));
            assertThat(read.attemptLimit()).isEqualTo(2);
            assertThat(read.accessMode()).isEqualTo(AccessMode.AUTHENTICATED);
            String url = "/api/surveys/" + id;
            assertThat(alice.patch(url, """
                    {"title":"Изменено","description":"Новое","accessMode":"AUTHENTICATED"}
                    """).statusCode()).isEqualTo(HTTP_OK);
            assertThat(alice.patch(url, """
                    {"title":"Изменено","description":"Новое","attemptLimit":2}
                    """).statusCode()).isEqualTo(HTTP_OK);
            for (String value : List.of("3", "null")) {
                assertError(alice.patch(url, """
                        {"title":"Не сохранять","attemptLimit":%s}
                        """.formatted(value)), HTTP_CONFLICT, "SURVEY_SETTINGS_LOCKED",
                        "Настройки доступа можно менять только у черновика");
            }
            assertError(alice.patch(url, """
                    {"title":"Не сохранять","accessMode":"OPEN"}
                    """), HTTP_CONFLICT, "SURVEY_SETTINGS_LOCKED",
                    "Настройки доступа можно менять только у черновика");
            assertThat(read(alice.get("/api/surveys/" + id), SurveyDraft.class)).isEqualTo(updated);
            assertError(alice.delete("/api/surveys/" + id), HTTP_CONFLICT, "SURVEY_NOT_DRAFT", NOT_DRAFT_MESSAGE);

            Survey persisted = surveys.findById(id).orElseThrow();
            assertThat(persisted.getTitle()).isEqualTo("Изменено");
            assertThat(persisted.getDescription()).isEqualTo("Новое");
            assertThat(persisted.getStatus()).isEqualTo(status);
            assertThat(persisted.getAccessMode()).isEqualTo(before.getAccessMode());
            assertThat(persisted.getAttemptLimit()).isEqualTo(before.getAttemptLimit());
            assertThat(persisted.getPublicId()).isEqualTo(before.getPublicId()).isNotNull();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"POST", "PATCH", "DELETE"})
    void sessionChangedAfterMeRejectsWrite(String method) throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        String expected = jsonMapper.readTree(alice.get("/api/auth/me").body()).get("id").asString();
        Browser bob = registeredAndLoggedIn(BOB);
        SurveyDraft draft = read(bob.post("/api/surveys", draftBody("Оригинал", "Б")), SurveyDraft.class);

        bob.expectedIds = List.of(expected);
        assertError(bob.writeDraft(method, draft.id()), HTTP_PRECON_FAILED, "SESSION_CHANGED", "Аккаунт изменился");
        assertThat(count("select count(*) from survey")).isOne();
        assertThat(read(bob.get("/api/surveys/" + draft.id()), SurveyDraft.class)).isEqualTo(draft);
    }

    @ParameterizedTest
    @ValueSource(strings = {"POST", "PATCH", "DELETE"})
    void requiresExactlyOneCanonicalUserId(String method) throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        SurveyDraft draft = read(alice.post("/api/surveys", draftBody("Оригинал", "А")), SurveyDraft.class);
        String id = alice.expectedIds.getFirst();
        for (List<String> values : List.of(List.<String>of(), List.of(""), List.of("0"), List.of("-1"),
                List.of("+" + id), List.of("0" + id), List.of("1.0"), List.of("9223372036854775808"),
                List.of(id, id), List.of(id + "," + id), List.of(id, "42"))) {
            alice.expectedIds = values;
            assertError(alice.writeDraft(method, draft.id()), HTTP_BAD_REQUEST, "VALIDATION_ERROR",
                    "Некорректный идентификатор аккаунта");
        }
        alice.expectedIds = List.of(Long.toString(Long.MAX_VALUE));
        assertError(alice.writeDraft(method, draft.id()), HTTP_PRECON_FAILED, "SESSION_CHANGED", "Аккаунт изменился");
        assertThat(count("select count(*) from survey")).isOne();
        assertThat(read(alice.get("/api/surveys/" + draft.id()), SurveyDraft.class)).isEqualTo(draft);
    }

    @Test
    void rejectsBlankBomTitleAndPreservesOrdinaryDraft() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        SurveyDraft draft = read(alice.post("/api/surveys", draftBody("Обычный", "Описание")), SurveyDraft.class);
        assertError(alice.post("/api/surveys", draftBody("\uFEFF", null)),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите название опроса");
        assertError(alice.patch("/api/surveys/" + draft.id(), draftBody(" \uFEFF\u00A0", null)),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите название опроса");
        assertThat(count("select count(*) from survey")).isOne();
        assertThat(read(alice.get("/api/surveys/" + draft.id()), SurveyDraft.class)).isEqualTo(draft);
    }

    private Long createSurveyWithStatus(String authorEmail, String title, SurveyStatus status) {
        User author = users.findByEmail(authorEmail).orElseThrow();
        Survey survey = new Survey(author, title);
        survey.setStatus(status);
        if (status != SurveyStatus.DRAFT) {
            survey.setAccessMode(AccessMode.AUTHENTICATED);
            survey.setAttemptLimit(2);
            survey.setPublicId(UUID.randomUUID().toString().replace("-", ""));
        }
        return surveys.saveAndFlush(survey).getId();
    }

    private long count(String sql) {
        return jdbcTemplate.queryForObject(sql, Long.class);
    }

    private Browser registeredAndLoggedIn(String email) throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        String credentials = jsonMapper.writeValueAsString(Map.of("email", email, "password", PASSWORD));
        assertThat(browser.post("/api/auth/register", credentials).statusCode()).isEqualTo(HTTP_CREATED);
        assertThat(browser.post("/api/auth/login", credentials).statusCode()).isEqualTo(HTTP_OK);
        browser.expectedIds = List.of(users.findByEmail(email).orElseThrow().getId().toString());
        return browser;
    }

    private String draftBody(String title, String description) {
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("title", title);
        fields.put("description", description);
        return jsonMapper.writeValueAsString(fields);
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

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** HTTP-клиент с cookie и CSRF-заголовком, как браузер с клиентским приложением. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        private List<String> expectedIds = List.of();

        HttpResponse<String> writeDraft(String method, long id) throws IOException, InterruptedException {
            String path = "/api/surveys/" + id;
            String body = draftBody("Изменено", null);
            return switch (method) {
                case "POST" -> post("/api/surveys", body);
                case "PATCH" -> patch(path, body);
                case "DELETE" -> delete(path);
                default -> throw new IllegalArgumentException(method);
            };
        }

        void fetchCsrfToken() throws IOException, InterruptedException {
            assertThat(get("/api/auth/csrf").statusCode()).isEqualTo(HTTP_NO_CONTENT);
        }

        HttpResponse<String> get(String path) throws IOException, InterruptedException {
            return client.send(HttpRequest.newBuilder(uri(path)).GET().build(), HttpResponse.BodyHandlers.ofString());
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            return postWithToken(path, json, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> postWithToken(String path, String json, String csrfToken)
                throws IOException, InterruptedException {
            return sendMutating("POST", path, json, csrfToken);
        }

        HttpResponse<String> patch(String path, String json) throws IOException, InterruptedException {
            return patchWithToken(path, json, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> patchWithToken(String path, String json, String csrfToken)
                throws IOException, InterruptedException {
            return sendMutating("PATCH", path, json, csrfToken);
        }

        HttpResponse<String> delete(String path) throws IOException, InterruptedException {
            return deleteWithToken(path, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> deleteWithToken(String path, String csrfToken) throws IOException, InterruptedException {
            HttpRequest.Builder request = HttpRequest.newBuilder(uri(path)).DELETE();
            expectedIds.forEach(value -> request.header("X-Expected-User-Id", value));
            if (csrfToken != null) {
                request.header("X-XSRF-TOKEN", csrfToken);
            }
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }

        private HttpResponse<String> sendMutating(String method, String path, String json, String csrfToken)
                throws IOException, InterruptedException {
            HttpRequest.Builder request = HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .method(method, HttpRequest.BodyPublishers.ofString(json));
            expectedIds.forEach(value -> request.header("X-Expected-User-Id", value));
            if (csrfToken != null) {
                request.header("X-XSRF-TOKEN", csrfToken);
            }
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }

        String cookie(String name) {
            List<HttpCookie> stored = cookies.getCookieStore().get(uri("/"));
            return stored.stream().filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst().orElse(null);
        }
    }
}
