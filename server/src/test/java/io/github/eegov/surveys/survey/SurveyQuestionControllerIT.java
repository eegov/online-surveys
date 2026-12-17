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
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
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
 * Интеграционные HTTP-тесты API вопросов и вариантов ответа черновика: реальный PostgreSQL,
 * сессия {@code AuthUser}, CSRF, изоляция двух авторов и гостя, защита от смешения опросов
 * и подмены ID, границы валидации и сохранность данных при отказе.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SurveyQuestionControllerIT {

    private static final String ALICE = "alice@example.com";
    private static final String BOB = "bob@example.com";
    private static final String PASSWORD = "secret-password";
    private static final String EMOJI = "\uD83D\uDE00";
    private static final String CSRF_MESSAGE = "Сессия устарела. Обновите страницу и повторите действие";
    private static final String UNAUTHORIZED_MESSAGE = "Требуется вход в систему";
    private static final String NOT_FOUND_MESSAGE = "Ресурс не найден";
    private static final String LOCKED_MESSAGE = "Изменять вопросы и варианты можно только у черновика";
    private static final String BAD_REQUEST_MESSAGE = "Некорректный формат запроса";
    private static final long UNKNOWN_ID = 999_999L;
    private static final int THREE_OPTIONS = 3;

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

    @BeforeEach
    void clearDatabase() {
        jdbcTemplate.update("delete from users");
    }

    @Test
    void authorPerformsQuestionCrudAndPersistsOrder() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Long surveyId = createSurvey(ALICE, "Анкета", SurveyStatus.DRAFT);
        String base = "/api/surveys/" + surveyId + "/questions";

        assertThat(readList(alice.get(base))).isEmpty();

        HttpResponse<String> r1 = alice.post(base, createBody("SINGLE_CHOICE", "  Курс понравился?  ",
                List.of(" Да ", "Нет")));
        assertThat(r1.statusCode()).isEqualTo(HTTP_CREATED);
        SurveyQuestion first = read(r1, SurveyQuestion.class);
        assertThat(first.type()).isEqualTo(QuestionType.SINGLE_CHOICE);
        assertThat(first.text()).isEqualTo("Курс понравился?");
        assertThat(first.options()).extracting(QuestionOption::text).containsExactly("Да", "Нет");

        HttpResponse<String> r2 = alice.post(base, createBody("MULTIPLE_CHOICE", "Что полезно?",
                List.of("Git", "CI")));
        assertThat(r2.statusCode()).isEqualTo(HTTP_CREATED);
        SurveyQuestion second = read(r2, SurveyQuestion.class);
        assertThat(readList(alice.get(base))).containsExactly(first, second);

        SurveyQuestion updated = read(alice.patch(base + "/" + first.id(),
                updateBody("MULTIPLE_CHOICE", "Обновлённый вопрос")), SurveyQuestion.class);
        assertThat(updated.type()).isEqualTo(QuestionType.MULTIPLE_CHOICE);
        assertThat(updated.text()).isEqualTo("Обновлённый вопрос");
        assertThat(updated.options()).isEqualTo(first.options());

        List<SurveyQuestion> reordered = readList(alice.put(base + "/order",
                orderBody(List.of(second.id(), first.id()))));
        assertThat(reordered).extracting(SurveyQuestion::id).containsExactly(second.id(), first.id());
        assertThat(readList(alice.get(base))).isEqualTo(reordered);

        HttpResponse<String> deleted = alice.delete(base + "/" + second.id());
        assertThat(deleted.statusCode()).isEqualTo(HTTP_NO_CONTENT);
        assertThat(deleted.body()).isEmpty();
        assertThat(readList(alice.get(base))).extracting(SurveyQuestion::id).containsExactly(first.id());
        assertThat(questionRows(surveyId)).containsExactly("1:MULTIPLE_CHOICE:Обновлённый вопрос");
    }

    @Test
    void authorPerformsOptionCrudAndPersistsOrder() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Long surveyId = createSurvey(ALICE, "Варианты", SurveyStatus.DRAFT);
        String base = "/api/surveys/" + surveyId + "/questions";
        SurveyQuestion q = read(alice.post(base, createBody("SINGLE_CHOICE", "Оценка", List.of("Да", "Нет"))),
                SurveyQuestion.class);

        HttpResponse<String> added = alice.post(base + "/" + q.id() + "/options", optionBody("  Иногда  "));
        assertThat(added.statusCode()).isEqualTo(HTTP_CREATED);
        SurveyQuestion withThree = read(added, SurveyQuestion.class);
        assertThat(withThree.options()).hasSize(THREE_OPTIONS);
        Long opt1 = withThree.options().get(0).id();
        Long opt2 = withThree.options().get(1).id();
        Long opt3 = withThree.options().get(2).id();

        SurveyQuestion renamed = read(alice.patch(base + "/" + q.id() + "/options/" + opt3,
                optionBody("Частично")), SurveyQuestion.class);
        assertThat(renamed.options()).extracting(QuestionOption::text).containsExactly("Да", "Нет", "Частично");

        SurveyQuestion reordered = read(alice.put(base + "/" + q.id() + "/options/order",
                orderBody(List.of(opt3, opt1, opt2))), SurveyQuestion.class);
        assertThat(reordered.options()).extracting(QuestionOption::text).containsExactly("Частично", "Да", "Нет");

        SurveyQuestion afterDelete = read(alice.delete(base + "/" + q.id() + "/options/" + opt1),
                SurveyQuestion.class);
        assertThat(afterDelete.options()).extracting(QuestionOption::text).containsExactly("Частично", "Нет");
        assertThat(readList(alice.get(base))).containsExactly(afterDelete);
        assertThat(optionRows(q.id())).containsExactly("1:Частично", "2:Нет");
    }

    @Test
    void authorIdInRequestBodyIsIgnoredAndTakenFromSession() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        registeredAndLoggedIn(BOB);
        Long aliceSurvey = createSurvey(ALICE, "Алиса", SurveyStatus.DRAFT);
        Long bobId = users.findByLogin(BOB).orElseThrow().getId();

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("type", "SINGLE_CHOICE");
        body.put("text", "Вопрос");
        body.put("options", List.of("Да"));
        body.put("authorId", bobId);

        HttpResponse<String> response = alice.post("/api/surveys/" + aliceSurvey + "/questions",
                jsonMapper.writeValueAsString(body));
        assertThat(response.statusCode()).isEqualTo(HTTP_CREATED);
        assertThat(readList(alice.get("/api/surveys/" + aliceSurvey + "/questions"))).hasSize(1);
    }

    @Test
    void guestCannotCallAnyQuestionOrOptionEndpoint() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Long surveyId = createSurvey(ALICE, "Черновик", SurveyStatus.DRAFT);
        String base = "/api/surveys/" + surveyId + "/questions";
        SurveyQuestion q = read(alice.post(base, createBody("SINGLE_CHOICE", "В1", List.of("А", "Б"))),
                SurveyQuestion.class);
        Long optId = q.options().getFirst().id();

        Browser guest = new Browser();
        guest.fetchCsrfToken();

        assertError(guest.get(base), HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.post(base, createBody("SINGLE_CHOICE", "В2", List.of("Да"))),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.patch(base + "/" + q.id(), updateBody("MULTIPLE_CHOICE", "Х")),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.delete(base + "/" + q.id()), HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.put(base + "/order", orderBody(List.of(q.id()))),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.post(base + "/" + q.id() + "/options", optionBody("В")),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.patch(base + "/" + q.id() + "/options/" + optId, optionBody("Г")),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.delete(base + "/" + q.id() + "/options/" + optId),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);
        assertError(guest.put(base + "/" + q.id() + "/options/order",
                        orderBody(List.of(optId, q.options().get(1).id()))),
                HTTP_UNAUTHORIZED, "UNAUTHORIZED", UNAUTHORIZED_MESSAGE);

        assertThat(readList(alice.get(base))).containsExactly(q);
    }

    @Test
    void mutatingEndpointsRejectMissingOrForgedCsrfAndPreserveData() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Long surveyId = createSurvey(ALICE, "CSRF", SurveyStatus.DRAFT);
        String base = "/api/surveys/" + surveyId + "/questions";
        SurveyQuestion q = read(alice.post(base, createBody("SINGLE_CHOICE", "В1", List.of("А", "Б"))),
                SurveyQuestion.class);
        Long optId = q.options().getFirst().id();

        assertError(alice.send("POST", base, createBody("SINGLE_CHOICE", "В2", List.of("Да")), null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.send("PATCH", base + "/" + q.id(), updateBody("MULTIPLE_CHOICE", "Х"), "forged"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.send("DELETE", base + "/" + q.id(), null, null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.send("PUT", base + "/order", orderBody(List.of(q.id())), "forged"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.send("POST", base + "/" + q.id() + "/options", optionBody("В"), null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.send("PATCH", base + "/" + q.id() + "/options/" + optId, optionBody("Г"), "forged"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.send("DELETE", base + "/" + q.id() + "/options/" + optId, null, null),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(alice.send("PUT", base + "/" + q.id() + "/options/order",
                        orderBody(List.of(optId, q.options().get(1).id())), "forged"),
                HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);

        assertThat(readList(alice.get(base))).containsExactly(q);
    }

    @Test
    void foreignAuthorCannotAccessOrModifyDraftOrPublishedSurveys() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Browser bob = registeredAndLoggedIn(BOB);
        Long draftId = createSurvey(ALICE, "Алиса", SurveyStatus.DRAFT);
        Long publishedId = createSurvey(ALICE, "Опубликован", SurveyStatus.PUBLISHED);
        String base = "/api/surveys/" + draftId + "/questions";
        SurveyQuestion q = read(alice.post(base, createBody("SINGLE_CHOICE", "Секрет", List.of("Да", "Нет"))),
                SurveyQuestion.class);
        Long optId = q.options().getFirst().id();

        for (String targetBase : List.of(base, "/api/surveys/" + publishedId + "/questions",
                "/api/surveys/" + UNKNOWN_ID + "/questions")) {
            assertError(bob.get(targetBase), HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
            assertError(bob.post(targetBase, createBody("SINGLE_CHOICE", "Чужое", List.of("Да"))),
                    HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
            assertError(bob.put(targetBase + "/order", orderBody(List.of(q.id()))),
                    HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        }
        assertError(bob.patch(base + "/" + q.id(), updateBody("MULTIPLE_CHOICE", "Х")),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(bob.delete(base + "/" + q.id()), HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(bob.post(base + "/" + q.id() + "/options", optionBody("Х")),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(bob.patch(base + "/" + q.id() + "/options/" + optId, optionBody("Х")),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(bob.delete(base + "/" + q.id() + "/options/" + optId),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(bob.put(base + "/" + q.id() + "/options/order",
                        orderBody(List.of(q.options().get(1).id(), optId))),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);

        assertThat(readList(alice.get(base))).containsExactly(q);
    }

    @Test
    void mismatchedSurveyOrQuestionIdsAreRejectedWithoutMixingSurveys() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Long survey1 = createSurvey(ALICE, "Опрос 1", SurveyStatus.DRAFT);
        Long survey2 = createSurvey(ALICE, "Опрос 2", SurveyStatus.DRAFT);
        String base1 = "/api/surveys/" + survey1 + "/questions";
        String base2 = "/api/surveys/" + survey2 + "/questions";

        SurveyQuestion q1a = read(alice.post(base1, createBody("SINGLE_CHOICE", "В1А", List.of("А1", "А2"))),
                SurveyQuestion.class);
        SurveyQuestion q1b = read(alice.post(base1, createBody("SINGLE_CHOICE", "В1Б", List.of("Б1", "Б2"))),
                SurveyQuestion.class);
        SurveyQuestion q2 = read(alice.post(base2, createBody("SINGLE_CHOICE", "В2", List.of("В1", "В2"))),
                SurveyQuestion.class);
        Long opt1a = q1a.options().getFirst().id();
        Long opt1b = q1b.options().getFirst().id();

        // Подмена surveyId для вопроса и варианта из другого опроса того же автора.
        assertError(alice.patch(base2 + "/" + q1a.id(), updateBody("MULTIPLE_CHOICE", "Подмена")),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(alice.delete(base2 + "/" + q1a.id()), HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(alice.post(base2 + "/" + q1a.id() + "/options", optionBody("Лишний")),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(alice.put(base2 + "/" + q1a.id() + "/options/order",
                        orderBody(List.of(q1a.options().get(1).id(), opt1a))),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(alice.patch(base2 + "/" + q1a.id() + "/options/" + opt1a, optionBody("Подмена")),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(alice.delete(base2 + "/" + q1a.id() + "/options/" + opt1a),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);

        // Подмена questionId внутри одного опроса для варианта другого вопроса.
        assertError(alice.patch(base1 + "/" + q1b.id() + "/options/" + opt1a, optionBody("Подмена")),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
        assertError(alice.delete(base1 + "/" + q1b.id() + "/options/" + opt1a),
                HTTP_NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);

        // Перестановка с чужим ID из другого опроса или вопроса.
        assertError(alice.put(base1 + "/order", orderBody(List.of(q1a.id(), q2.id()))),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR",
                "Новый порядок должен включать все вопросы ровно один раз");
        assertError(alice.put(base1 + "/" + q1a.id() + "/options/order",
                        orderBody(List.of(opt1a, opt1b))),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR",
                "Новый порядок должен включать все варианты ровно один раз");

        assertThat(readList(alice.get(base1))).containsExactly(q1a, q1b);
        assertThat(readList(alice.get(base2))).containsExactly(q2);
    }

    @Test
    void validationBoundariesInvalidOrdersAndTextQuestionAreRejectedWithoutDataLoss() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Long surveyId = createSurvey(ALICE, "Валидация", SurveyStatus.DRAFT);
        String base = "/api/surveys/" + surveyId + "/questions";

        String maxQuestion = EMOJI.repeat(SurveyQuestionService.QUESTION_TEXT_MAX_LENGTH);
        String maxOption = EMOJI.repeat(SurveyQuestionService.OPTION_TEXT_MAX_LENGTH);
        HttpResponse<String> boundary = alice.post(base, createBody("SINGLE_CHOICE",
                " \u2003" + maxQuestion + "\u3000 ", List.of(" \u2003" + maxOption + "\u3000 ")));
        assertThat(boundary.statusCode()).isEqualTo(HTTP_CREATED);
        SurveyQuestion saved = read(boundary, SurveyQuestion.class);
        assertThat(saved.text()).isEqualTo(maxQuestion);
        assertThat(saved.options().getFirst().text()).isEqualTo(maxOption);
        Long onlyOption = saved.options().getFirst().id();

        // Нельзя удалить последний вариант или создать вопрос без вариантов.
        assertError(alice.delete(base + "/" + saved.id() + "/options/" + onlyOption),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "У вопроса должен остаться хотя бы один вариант ответа");
        assertError(alice.post(base, createBody("SINGLE_CHOICE", "Без вариантов", List.of())),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Добавьте хотя бы один вариант ответа");
        assertError(alice.post(base, createBody("SINGLE_CHOICE", "С пустым", Arrays.asList("Да", null))),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Введите текст варианта ответа");

        // Границы длины, пустой текст, неразрывный пробел на границе длины (Java strip), TEXT и битый JSON.
        assertError(alice.post(base, createBody("TEXT", "Текстовый", List.of("Да"))),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR",
                "У текстового вопроса нет вариантов ответа");
        assertError(alice.post(base, createBody("SINGLE_CHOICE", "я".repeat(
                        SurveyQuestionService.QUESTION_TEXT_MAX_LENGTH) + "\u00A0", List.of("Да"))),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Текст вопроса должен быть не длиннее 1000 символов");
        assertError(alice.post(base, createBody("SINGLE_CHOICE", "Вопрос",
                        List.of(maxOption + "я"))),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Текст варианта ответа должен быть не длиннее 500 символов");
        assertError(alice.post(base, "{\"type\":\"UNKNOWN\",\"text\":\"А\",\"options\":[\"Б\"]}"),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);
        assertError(alice.get("/api/surveys/not-a-number/questions"),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);

        // Неверный порядок (дубликат, null, пропуск).
        assertError(alice.put(base + "/order", orderBody(Arrays.asList(saved.id(), null))),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR",
                "Новый порядок должен включать все вопросы ровно один раз");
        assertError(alice.put(base + "/" + saved.id() + "/options/order", orderBody(List.of())),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR",
                "Новый порядок должен включать все варианты ровно один раз");

        // Существующий текстовый вопрос не принимает операции над вариантами.
        Question textQuestion = questions.saveAndFlush(
                new Question(surveys.getReferenceById(surveyId), 2, QuestionType.TEXT, "Комментарий"));
        assertError(alice.post(base + "/" + textQuestion.getId() + "/options", optionBody("Да")),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "У текстового вопроса нет вариантов ответа");

        assertThat(readList(alice.get(base))).hasSize(2);
        assertThat(optionRows(saved.id())).containsExactly("1:" + maxOption);
    }

    @Test
    void textAndOtherRoundTripAndChangeTypeAtomically() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Long id = createSurvey(ALICE, "Опрос", SurveyStatus.DRAFT);
        String base = "/api/surveys/" + id + "/questions";
        String text = """
                {"type":"TEXT","text":"Комментарий","options":[]}
                """;
        String choice = """
                {"type":"SINGLE_CHOICE","text":"Выбор","options":["Да"],"allowOther":true}
                """;
        SurveyQuestion first = read(alice.post(base, text), SurveyQuestion.class);
        SurveyQuestion second = read(alice.post(base, choice), SurveyQuestion.class);
        assertThat(first.type()).isEqualTo(QuestionType.TEXT);
        assertThat(second.allowOther()).isTrue();
        assertThat(readList(alice.get(base))).containsExactly(first, second);
        String url = base + "/" + second.id();
        assertThat(alice.patch(url, choice.replace("SINGLE_CHOICE", "TEXT")).statusCode())
                .isEqualTo(HTTP_BAD_REQUEST);
        assertThat(readList(alice.get(base))).containsExactly(first, second);
        SurveyQuestion converted = read(alice.patch(url, text), SurveyQuestion.class);
        assertThat(converted.allowOther()).isFalse();
        assertThat(optionRows(second.id())).isEmpty();
        SurveyQuestion restored = read(alice.patch(url, choice), SurveyQuestion.class);
        assertThat(restored.allowOther()).isTrue();
        assertThat(optionRows(second.id())).containsExactly("1:Да");
        assertThat(readList(alice.get(base))).containsExactly(first, restored);
    }

    @Test
    void requiredFlagRoundTripsSurvivesTypeChangesAndIsLockedAfterPublication() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        Long id = createSurvey(ALICE, "Обязательность", SurveyStatus.DRAFT);
        String base = "/api/surveys/" + id + "/questions";
        SurveyQuestion optional = read(alice.post(base, createBody("SINGLE_CHOICE", "Можно пропустить",
                List.of("Да"))), SurveyQuestion.class);
        SurveyQuestion required = read(alice.post(base, """
                {"type":"SINGLE_CHOICE","text":"Нужен ответ","options":["Да"],"allowOther":true,"required":true}
                """), SurveyQuestion.class);
        assertThat(optional.required()).isFalse();
        assertThat(required.required()).isTrue();
        assertThat(readList(alice.get(base))).containsExactly(optional, required);

        String url = base + "/" + required.id();
        SurveyQuestion text = read(alice.patch(url, """
                {"type":"TEXT","text":"Нужен ответ","options":[]}
                """), SurveyQuestion.class);
        assertThat(text.required()).isTrue();
        SurveyQuestion choice = read(alice.patch(url, """
                {"type":"MULTIPLE_CHOICE","text":"Нужен ответ","options":["Да"],"allowOther":true}
                """), SurveyQuestion.class);
        assertThat(choice.required()).isTrue();
        SurveyQuestion relaxed = read(alice.patch(url, """
                {"type":"MULTIPLE_CHOICE","text":"Нужен ответ","required":false}
                """), SurveyQuestion.class);
        assertThat(relaxed.required()).isFalse();
        assertThat(relaxed.allowOther()).isTrue();
        assertThat(alice.patch(url, """
                {"type":"MULTIPLE_CHOICE","text":"Нужен ответ","required":"да"}
                """).statusCode()).isEqualTo(HTTP_BAD_REQUEST);
        SurveyQuestion strict = read(alice.patch(base + "/" + optional.id(), """
                {"type":"SINGLE_CHOICE","text":"Можно пропустить","required":true}
                """), SurveyQuestion.class);
        assertThat(strict.required()).isTrue();
        assertThat(readList(alice.get(base))).containsExactly(strict, relaxed);
        assertThat(requiredRows(id)).containsExactly(true, false);

        jdbcTemplate.update("update survey set status = 'PUBLISHED' where id = ?", id);
        assertError(alice.patch(url, """
                {"type":"MULTIPLE_CHOICE","text":"Нужен ответ","required":true}
                """), HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
        assertThat(requiredRows(id)).containsExactly(true, false);
    }

    @Test
    void nonDraftSurveysReturnConflictForAllOperationsAndKeepDataIntact() throws Exception {
        Browser alice = registeredAndLoggedIn(ALICE);
        for (SurveyStatus status : new SurveyStatus[] {SurveyStatus.PUBLISHED, SurveyStatus.CLOSED}) {
            Long surveyId = createSurvey(ALICE, "Не черновик " + status, SurveyStatus.DRAFT);
            String base = "/api/surveys/" + surveyId + "/questions";
            SurveyQuestion q = read(alice.post(base, createBody("SINGLE_CHOICE", "В1", List.of("А", "Б"))),
                    SurveyQuestion.class);
            Long optId = q.options().getFirst().id();
            jdbcTemplate.update("update survey set status = ? where id = ?", status.name(), surveyId);

            assertError(alice.get(base), HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
            assertError(alice.post(base, createBody("SINGLE_CHOICE", "В2", List.of("Да"))),
                    HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
            assertError(alice.patch(base + "/" + q.id(), updateBody("MULTIPLE_CHOICE", "Х")),
                    HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
            assertError(alice.delete(base + "/" + q.id()), HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
            assertError(alice.put(base + "/order", orderBody(List.of(q.id()))),
                    HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
            assertError(alice.post(base + "/" + q.id() + "/options", optionBody("В")),
                    HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
            assertError(alice.patch(base + "/" + q.id() + "/options/" + optId, optionBody("Г")),
                    HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
            assertError(alice.delete(base + "/" + q.id() + "/options/" + optId),
                    HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);
            assertError(alice.put(base + "/" + q.id() + "/options/order",
                            orderBody(List.of(q.options().get(1).id(), optId))),
                    HTTP_CONFLICT, "SURVEY_NOT_DRAFT", LOCKED_MESSAGE);

            assertThat(questionRows(surveyId)).containsExactly("1:SINGLE_CHOICE:В1");
            assertThat(optionRows(q.id())).containsExactly("1:А", "2:Б");
        }
    }

    private Long createSurvey(String authorLogin, String title, SurveyStatus status) {
        User author = users.findByLogin(authorLogin).orElseThrow();
        Survey survey = new Survey(author, title);
        survey.setStatus(status);
        return surveys.saveAndFlush(survey).getId();
    }

    private List<String> questionRows(Long surveyId) {
        return jdbcTemplate.queryForList(
                "select position || ':' || type || ':' || text from question where survey_id = ? order by position",
                String.class, surveyId);
    }

    private List<Boolean> requiredRows(Long surveyId) {
        return jdbcTemplate.queryForList("select required from question where survey_id = ? order by position",
                Boolean.class, surveyId);
    }

    private List<String> optionRows(Long questionId) {
        return jdbcTemplate.queryForList(
                "select position || ':' || text from answer_option where question_id = ? order by position",
                String.class, questionId);
    }

    private Browser registeredAndLoggedIn(String login) throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        String credentials = jsonMapper.writeValueAsString(Map.of("login", login, "password", PASSWORD));
        assertThat(browser.post("/api/auth/register", credentials).statusCode()).isEqualTo(HTTP_CREATED);
        assertThat(browser.post("/api/auth/login", credentials).statusCode()).isEqualTo(HTTP_OK);
        return browser;
    }

    private String createBody(String type, String text, List<String> options) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("type", type);
        body.put("text", text);
        body.put("options", options);
        return jsonMapper.writeValueAsString(body);
    }

    private String updateBody(String type, String text) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("type", type);
        body.put("text", text);
        return jsonMapper.writeValueAsString(body);
    }

    private String optionBody(String text) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("text", text);
        return jsonMapper.writeValueAsString(body);
    }

    private String orderBody(List<Long> ids) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("ids", ids);
        return jsonMapper.writeValueAsString(body);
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

    private List<SurveyQuestion> readList(HttpResponse<String> response) {
        assertThat(response.statusCode()).isEqualTo(HTTP_OK);
        return List.of(jsonMapper.readValue(response.body(), SurveyQuestion[].class));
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

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            return send("POST", path, json, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> patch(String path, String json) throws IOException, InterruptedException {
            return send("PATCH", path, json, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> put(String path, String json) throws IOException, InterruptedException {
            return send("PUT", path, json, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> delete(String path) throws IOException, InterruptedException {
            return send("DELETE", path, null, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> send(String method, String path, String json, String csrfToken)
                throws IOException, InterruptedException {
            HttpRequest.BodyPublisher publisher = json == null
                    ? HttpRequest.BodyPublishers.noBody()
                    : HttpRequest.BodyPublishers.ofString(json);
            HttpRequest.Builder request = HttpRequest.newBuilder(uri(path)).method(method, publisher);
            if (json != null) {
                request.header("Content-Type", "application/json");
            }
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
