package io.github.eegov.surveys.survey;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.IntStream;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Вопросы и варианты ответа черновика на настоящем PostgreSQL со схемой V1. Каждый вызов сервиса идёт
 * в своей транзакции и фиксируется, поэтому повторное чтение и SQL-запросы видят то, что действительно
 * сохранено, а отклонённый вызов проверяется по неизменным данным в базе.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class SurveyQuestionServiceIT {

    private static final int THREADS = 2;

    private static final int ADDITIONS_PER_THREAD = 5;

    /** Сколько ждать, пока параллельный вызов упрётся в блокировку или ответит. */
    private static final long WAIT_MILLIS = 10_000;

    private static final long POLL_MILLIS = 20;

    private static final String EMOJI = "😀";

    /** Сдвиг, дающий идентификатор, которого нет в базе. */
    private static final long MISSING_ID_OFFSET = 1000;

    private static final String QUESTION_ROWS =
            "select position || ':' || type || ':' || text from question where survey_id = ? order by position";

    private static final String OPTION_ROWS =
            "select position || ':' || text from answer_option where question_id = ? order by position";

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @Autowired
    private SurveyQuestionService service;

    @Autowired
    private UserRepository users;

    @Autowired
    private SurveyRepository surveys;

    @Autowired
    private QuestionRepository questions;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private PlatformTransactionManager transactionManager;

    private User alice;
    private User bob;

    @BeforeEach
    void createAuthors() {
        // Опросы, вопросы и варианты удаляются каскадом вместе с пользователями.
        jdbcTemplate.update("delete from users");
        alice = users.save(new User("alice@example.com", "hash"));
        bob = users.save(new User("bob@example.com", "hash"));
    }

    @Test
    void bothQuestionTypesAreSavedAndReadAgain() {
        Long survey = draftOf(alice);

        SurveyQuestion single = service.addQuestion(alice.getId(), survey, QuestionType.SINGLE_CHOICE,
                "  Курс понравился?  ", List.of(" Да ", "Нет"));
        SurveyQuestion multiple = service.addQuestion(alice.getId(), survey, QuestionType.MULTIPLE_CHOICE,
                "Какие темы полезны?", List.of("Git", "CI", "Тесты"));

        assertThat(service.list(alice.getId(), survey)).containsExactly(single, multiple);
        assertThat(single.text()).isEqualTo("Курс понравился?");
        assertThat(single.options()).extracting(QuestionOption::text).containsExactly("Да", "Нет");
        assertThat(rows(QUESTION_ROWS, survey)).containsExactly(
                "1:SINGLE_CHOICE:Курс понравился?", "2:MULTIPLE_CHOICE:Какие темы полезны?");
        assertThat(rows(OPTION_ROWS, multiple.id())).containsExactly("1:Git", "2:CI", "3:Тесты");
    }

    @Test
    void questionOrderStaysAfterReorderAndRereading() {
        Long survey = draftOf(alice);
        Long first = addQuestion(alice, survey, "Первый");
        Long second = addQuestion(alice, survey, "Второй");
        Long third = addQuestion(alice, survey, "Третий");

        List<SurveyQuestion> reordered =
                service.reorderQuestions(alice.getId(), survey, List.of(third, first, second));

        assertThat(reordered).extracting(SurveyQuestion::id).containsExactly(third, first, second);
        assertThat(service.list(alice.getId(), survey)).isEqualTo(reordered);
        assertThat(rows(QUESTION_ROWS, survey)).containsExactly(
                "1:SINGLE_CHOICE:Третий", "2:SINGLE_CHOICE:Первый", "3:SINGLE_CHOICE:Второй");
    }

    @Test
    void reorderMustListEveryQuestionExactlyOnce() {
        Long survey = draftOf(alice);
        Long first = addQuestion(alice, survey, "Первый");
        Long second = addQuestion(alice, survey, "Второй");
        Long foreign = addQuestion(bob, draftOf(bob), "Чужой");
        List<String> before = rows(QUESTION_ROWS, survey);

        for (List<Long> wrong : List.of(List.of(first), List.of(first, first), List.of(first, foreign),
                List.of(first, second, foreign))) {
            assertThatThrownBy(() -> service.reorderQuestions(alice.getId(), survey, wrong))
                    .isInstanceOf(InvalidQuestionException.class);
        }
        assertThatThrownBy(() -> service.reorderQuestions(alice.getId(), survey, null))
                .isInstanceOf(InvalidQuestionException.class);
        assertThat(rows(QUESTION_ROWS, survey)).isEqualTo(before);
    }

    @Test
    void questionWithoutOptionsIsNotSaved() {
        Long survey = draftOf(alice);

        assertThatThrownBy(() -> service.addQuestion(alice.getId(), survey, QuestionType.SINGLE_CHOICE, "Вопрос",
                List.of())).isInstanceOf(InvalidQuestionException.class)
                .hasMessage("Добавьте хотя бы один вариант ответа");
        assertThatThrownBy(() -> service.addQuestion(alice.getId(), survey, QuestionType.MULTIPLE_CHOICE, "Вопрос",
                null)).isInstanceOf(InvalidQuestionException.class);
        assertThatThrownBy(() -> service.addQuestion(alice.getId(), survey, QuestionType.SINGLE_CHOICE, "Вопрос",
                List.of("Да", "   "))).isInstanceOf(InvalidQuestionException.class);
        assertThat(count("select count(*) from question where survey_id = ?", survey)).isZero();

        SurveyQuestion question = service.addQuestion(alice.getId(), survey, QuestionType.SINGLE_CHOICE, "Вопрос",
                List.of("Единственный"));
        Long lastOption = question.options().getFirst().id();
        assertThatThrownBy(() -> service.deleteOption(alice.getId(), lastOption))
                .isInstanceOf(InvalidQuestionException.class)
                .hasMessage("У вопроса должен остаться хотя бы один вариант ответа");
        assertThat(rows(OPTION_ROWS, question.id())).containsExactly("1:Единственный");
    }

    @Test
    void questionIsUpdatedAndDeletedWithRenumbering() {
        Long survey = draftOf(alice);
        Long first = addQuestion(alice, survey, "Первый");
        Long second = addQuestion(alice, survey, "Второй");
        Long third = addQuestion(alice, survey, "Третий");

        SurveyQuestion updated = service.updateQuestion(alice.getId(), second, QuestionType.MULTIPLE_CHOICE,
                "Второй, несколько ответов");
        assertThat(updated.options()).extracting(QuestionOption::text).containsExactly("Да", "Нет");
        assertThat(service.list(alice.getId(), survey).get(1)).isEqualTo(updated);

        service.deleteQuestion(alice.getId(), second);

        assertThat(service.list(alice.getId(), survey)).extracting(SurveyQuestion::id).containsExactly(first, third);
        assertThat(rows(QUESTION_ROWS, survey)).containsExactly("1:SINGLE_CHOICE:Первый", "2:SINGLE_CHOICE:Третий");
        assertThat(count("select count(*) from answer_option where question_id = ?", second)).isZero();
    }

    @Test
    void optionsAreAddedUpdatedDeletedAndReordered() {
        Long survey = draftOf(alice);
        Long question = addQuestion(alice, survey, "Вопрос");

        SurveyQuestion added = service.addOption(alice.getId(), question, "  Не знаю ");
        assertThat(added.options()).extracting(QuestionOption::text).containsExactly("Да", "Нет", "Не знаю");
        Long yes = added.options().get(0).id();
        Long no = added.options().get(1).id();
        Long unsure = added.options().get(2).id();

        service.updateOption(alice.getId(), unsure, "Затрудняюсь ответить");
        service.deleteOption(alice.getId(), yes);
        assertThat(rows(OPTION_ROWS, question)).containsExactly("1:Нет", "2:Затрудняюсь ответить");

        SurveyQuestion reordered = service.reorderOptions(alice.getId(), question, List.of(unsure, no));
        assertThat(reordered.options()).extracting(QuestionOption::id).containsExactly(unsure, no);
        assertThat(service.list(alice.getId(), survey)).containsExactly(reordered);
        assertThat(rows(OPTION_ROWS, question)).containsExactly("1:Затрудняюсь ответить", "2:Нет");

        assertThatThrownBy(() -> service.reorderOptions(alice.getId(), question, List.of(no)))
                .isInstanceOf(InvalidQuestionException.class);
    }

    @Test
    void anotherAuthorsSurveyQuestionsAndOptionsBehaveAsMissing() {
        Long bobsSurvey = draftOf(bob);
        Long bobsQuestion = addQuestion(bob, bobsSurvey, "Вопрос Боба");
        Long bobsOption = service.list(bob.getId(), bobsSurvey).getFirst().options().getFirst().id();
        List<String> bobsQuestions = rows(QUESTION_ROWS, bobsSurvey);
        List<String> bobsOptions = rows(OPTION_ROWS, bobsQuestion);
        Long aliceId = alice.getId();

        for (Long survey : List.of(bobsSurvey, bobsSurvey + MISSING_ID_OFFSET)) {
            assertNotFound(() -> service.list(aliceId, survey), "Опрос");
            assertNotFound(() -> service.addQuestion(aliceId, survey, QuestionType.SINGLE_CHOICE, "Взлом",
                    List.of("Да")), "Опрос");
            assertNotFound(() -> service.reorderQuestions(aliceId, survey, List.of(bobsQuestion)), "Опрос");
        }
        for (Long question : List.of(bobsQuestion, bobsQuestion + MISSING_ID_OFFSET)) {
            assertNotFound(() -> service.updateQuestion(aliceId, question, QuestionType.SINGLE_CHOICE, "Взлом"),
                    "Вопрос");
            assertNotFound(() -> service.deleteQuestion(aliceId, question), "Вопрос");
            assertNotFound(() -> service.addOption(aliceId, question, "Взлом"), "Вопрос");
            assertNotFound(() -> service.reorderOptions(aliceId, question, List.of(bobsOption)), "Вопрос");
        }
        for (Long option : List.of(bobsOption, bobsOption + MISSING_ID_OFFSET)) {
            assertNotFound(() -> service.updateOption(aliceId, option, "Взлом"), "Вариант ответа");
            assertNotFound(() -> service.deleteOption(aliceId, option), "Вариант ответа");
        }

        Long ownQuestion = addQuestion(alice, draftOf(alice), "Свой");
        assertThatThrownBy(() -> service.reorderOptions(aliceId, ownQuestion, List.of(bobsOption)))
                .isInstanceOf(InvalidQuestionException.class);
        assertThat(rows(QUESTION_ROWS, bobsSurvey)).isEqualTo(bobsQuestions);
        assertThat(rows(OPTION_ROWS, bobsQuestion)).isEqualTo(bobsOptions);
    }

    @Test
    void publishedAndClosedSurveysKeepTheirQuestions() {
        for (SurveyStatus status : List.of(SurveyStatus.PUBLISHED, SurveyStatus.CLOSED)) {
            Long survey = draftOf(alice);
            Long question = addQuestion(alice, survey, "Вопрос");
            Long option = service.list(alice.getId(), survey).getFirst().options().getFirst().id();
            jdbcTemplate.update("update survey set status = ? where id = ?", status.name(), survey);
            Long aliceId = alice.getId();

            assertLocked(() -> service.list(aliceId, survey));
            assertLocked(() -> service.addQuestion(aliceId, survey, QuestionType.SINGLE_CHOICE, "Новый",
                    List.of("Да")));
            assertLocked(() -> service.reorderQuestions(aliceId, survey, List.of(question)));
            assertLocked(() -> service.updateQuestion(aliceId, question, QuestionType.MULTIPLE_CHOICE, "Новый"));
            assertLocked(() -> service.deleteQuestion(aliceId, question));
            assertLocked(() -> service.addOption(aliceId, question, "Новый"));
            assertLocked(() -> service.updateOption(aliceId, option, "Новый"));
            assertLocked(() -> service.deleteOption(aliceId, option));
            assertLocked(() -> service.reorderOptions(aliceId, question, List.of(option)));
            assertThat(rows(QUESTION_ROWS, survey)).containsExactly("1:SINGLE_CHOICE:Вопрос");
            assertThat(rows(OPTION_ROWS, question)).containsExactly("1:Да", "2:Нет");
        }
    }

    @Test
    void textLengthsFollowSchemaLimits() {
        Long survey = draftOf(alice);
        String longestQuestion = EMOJI + "в".repeat(SurveyQuestionService.QUESTION_TEXT_MAX_LENGTH - 1);
        String longestOption = EMOJI + "о".repeat(SurveyQuestionService.OPTION_TEXT_MAX_LENGTH - 1);

        SurveyQuestion saved = service.addQuestion(alice.getId(), survey, QuestionType.SINGLE_CHOICE,
                longestQuestion, List.of(longestOption));
        assertThat(service.list(alice.getId(), survey)).containsExactly(saved);
        assertThat(saved.text()).isEqualTo(longestQuestion);

        assertThatThrownBy(() -> service.updateQuestion(alice.getId(), saved.id(), QuestionType.SINGLE_CHOICE,
                longestQuestion + "в")).isInstanceOf(InvalidQuestionException.class)
                .hasMessage("Текст вопроса должен быть не длиннее 1000 символов");
        assertThatThrownBy(() -> service.addOption(alice.getId(), saved.id(), longestOption + "о"))
                .isInstanceOf(InvalidQuestionException.class)
                .hasMessage("Текст варианта ответа должен быть не длиннее 500 символов");
        assertThatThrownBy(() -> service.updateQuestion(alice.getId(), saved.id(), QuestionType.SINGLE_CHOICE,
                " \t ")).isInstanceOf(InvalidQuestionException.class).hasMessage("Введите текст вопроса");
        assertThatThrownBy(() -> service.updateOption(alice.getId(), saved.options().getFirst().id(), null))
                .isInstanceOf(InvalidQuestionException.class).hasMessage("Введите текст варианта ответа");
        assertThat(service.list(alice.getId(), survey)).containsExactly(saved);
    }

    @Test
    void onlyChoiceQuestionsAreEditedHere() {
        Long survey = draftOf(alice);
        Long choice = addQuestion(alice, survey, "С выбором");

        for (QuestionType wrong : new QuestionType[] {QuestionType.TEXT, null}) {
            assertThatThrownBy(() -> service.addQuestion(alice.getId(), survey, wrong, "Вопрос", List.of("Да")))
                    .isInstanceOf(InvalidQuestionException.class);
            assertThatThrownBy(() -> service.updateQuestion(alice.getId(), choice, wrong, "Вопрос"))
                    .isInstanceOf(InvalidQuestionException.class);
        }

        // Текстовый вопрос появится в отдельной задаче; здесь он только читается и участвует в порядке.
        Long text = questions.save(new Question(surveys.getReferenceById(survey), 2, QuestionType.TEXT, "Мнение"))
                .getId();
        assertThat(service.list(alice.getId(), survey)).extracting(SurveyQuestion::type)
                .containsExactly(QuestionType.SINGLE_CHOICE, QuestionType.TEXT);
        assertThatThrownBy(() -> service.addOption(alice.getId(), text, "Вариант"))
                .isInstanceOf(InvalidQuestionException.class);
        assertThat(service.reorderQuestions(alice.getId(), survey, List.of(text, choice)))
                .extracting(SurveyQuestion::id).containsExactly(text, choice);
    }

    @Test
    void concurrentAdditionsGetDistinctPositions() throws Exception {
        Long survey = draftOf(alice);
        ExecutorService executor = Executors.newFixedThreadPool(THREADS);
        try {
            List<Future<?>> tasks = new ArrayList<>();
            for (int thread = 0; thread < THREADS; thread++) {
                tasks.add(executor.submit(() -> {
                    for (int i = 0; i < ADDITIONS_PER_THREAD; i++) {
                        addQuestion(alice, survey, "Параллельный");
                    }
                }));
            }
            for (Future<?> task : tasks) {
                task.get();
            }
        } finally {
            executor.shutdown();
        }

        List<Integer> expected = IntStream.rangeClosed(1, THREADS * ADDITIONS_PER_THREAD).boxed().toList();
        assertThat(jdbcTemplate.queryForList("select position from question where survey_id = ? order by position",
                Integer.class, survey)).isEqualTo(expected);
    }

    /**
     * Правка, ждавшая блокировку опроса, читает вариант уже после неё и не возвращает позицию,
     * которую успела поменять другая транзакция.
     */
    @Test
    void editWaitingForSurveyLockKeepsPositionsCommittedMeanwhile() throws Exception {
        Long survey = draftOf(alice);
        Long question = addQuestion(alice, survey, "Вопрос");
        Long yes = service.list(alice.getId(), survey).getFirst().options().getFirst().id();
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            Future<?> edit = new TransactionTemplate(transactionManager).execute(status -> {
                lockSurveyRow(survey);
                Future<?> waiting = executor.submit(() -> service.updateOption(alice.getId(), yes, "Конечно"));
                awaitWaitingForLock();
                // Параллельная перестановка: «Да» и «Нет» меняются местами и фиксируются раньше правки.
                jdbcTemplate.update("update answer_option set position = 3 - position where question_id = ?",
                        question);
                return waiting;
            });
            edit.get(WAIT_MILLIS, TimeUnit.MILLISECONDS);
        } finally {
            executor.shutdownNow();
        }

        assertThat(rows(OPTION_ROWS, question)).containsExactly("1:Нет", "2:Конечно");
    }

    /** Опрос, который удалили, пока правка ждала блокировку, отвечает как несуществующий. */
    @Test
    void surveyDeletedWhileWaitingForLockIsReportedAsMissing() throws Exception {
        Long survey = draftOf(alice);
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            Future<?> edit = new TransactionTemplate(transactionManager).execute(status -> {
                lockSurveyRow(survey);
                Future<?> waiting = executor.submit(() -> service.addQuestion(alice.getId(), survey,
                        QuestionType.SINGLE_CHOICE, "Вопрос", List.of("Да")));
                awaitWaitingForLock();
                jdbcTemplate.update("delete from survey where id = ?", survey);
                return waiting;
            });
            assertThatThrownBy(() -> edit.get(WAIT_MILLIS, TimeUnit.MILLISECONDS))
                    .isInstanceOf(ExecutionException.class)
                    .hasCauseInstanceOf(SurveyContentNotFoundException.class);
        } finally {
            executor.shutdownNow();
        }
    }

    /** Чужой опрос отклоняется сразу и не ждёт, пока владелец закончит правку. */
    @Test
    void anotherAuthorDoesNotWaitForOwnersLock() throws Exception {
        Long bobsSurvey = draftOf(bob);
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                lockSurveyRow(bobsSurvey);
                Future<?> attempt = executor.submit(() -> service.addQuestion(alice.getId(), bobsSurvey,
                        QuestionType.SINGLE_CHOICE, "Взлом", List.of("Да")));
                assertThatThrownBy(() -> attempt.get(WAIT_MILLIS, TimeUnit.MILLISECONDS))
                        .isInstanceOf(ExecutionException.class)
                        .hasCauseInstanceOf(SurveyContentNotFoundException.class);
            });
        } finally {
            executor.shutdownNow();
        }
    }

    private void lockSurveyRow(Long survey) {
        jdbcTemplate.queryForObject("select id from survey where id = ? for update", Long.class, survey);
    }

    private void awaitWaitingForLock() {
        long deadline = System.currentTimeMillis() + WAIT_MILLIS;
        while (count("select count(*) from pg_locks where not granted and pid <> ?",
                jdbcTemplate.queryForObject("select pg_backend_pid()", Long.class)) == 0) {
            if (System.currentTimeMillis() > deadline) {
                throw new AssertionError("Правка не дошла до блокировки опроса");
            }
            try {
                Thread.sleep(POLL_MILLIS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError(e);
            }
        }
    }

    private Long draftOf(User author) {
        return surveys.save(new Survey(author, "Опрос")).getId();
    }

    private Long addQuestion(User author, Long survey, String text) {
        return service.addQuestion(author.getId(), survey, QuestionType.SINGLE_CHOICE, text, List.of("Да", "Нет"))
                .id();
    }

    private List<String> rows(String sql, Long id) {
        return jdbcTemplate.queryForList(sql, String.class, id);
    }

    private Integer count(String sql, Long id) {
        return jdbcTemplate.queryForObject(sql, Integer.class, id);
    }

    private static void assertNotFound(ThrowingCallable call, String kind) {
        assertThatThrownBy(call).isInstanceOf(SurveyContentNotFoundException.class).hasMessageStartingWith(kind);
    }

    private static void assertLocked(ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOf(SurveyContentLockedException.class);
    }
}
