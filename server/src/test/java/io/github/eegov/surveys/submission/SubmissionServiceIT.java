package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.submission.SubmissionAccess.Respondent;
import io.github.eegov.surveys.submission.SubmissionService.Attempt;
import io.github.eegov.surveys.survey.Survey;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class SubmissionServiceIT {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @Autowired
    private SubmissionService service;

    @Autowired
    private JdbcTemplate jdbc;

    private static final int TIMEOUT_SECONDS = 10;
    private long author;
    private long survey;
    private long single;
    private long multiple;
    private long text;
    private long yes;
    private long no;
    private long first;
    private long second;
    private final TestAccess access = new TestAccess(new Respondent("browser", null));

    private static class TestAccess implements SubmissionAccess {
        private final Respondent respondent;
        private volatile boolean exhausted;

        TestAccess(Respondent respondent) {
            this.respondent = respondent;
        }

        @Override
        public Respondent requireRespondent(Survey current) {
            return respondent;
        }

        @Override
        public void requireNewAttempt(Survey current, Respondent identified) {
            if (exhausted) {
                throw new IllegalStateException("Нет попыток");
            }
        }
    }

    @BeforeEach
    void prepareForm() {
        author = insert("insert into users (login, password_hash) values (?, 'hash')", UUID.randomUUID() + "@test");
        survey = createSurvey();
        text = insert("insert into question (survey_id, position, type, text) values (?, 3, 'TEXT', 'Почему?')",
                survey);
        multiple = insert("""
                insert into question (survey_id, position, type, text, allow_other)
                values (?, 2, 'MULTIPLE_CHOICE', 'Какие?', true)
                """, survey);
        single = insert("""
                insert into question (survey_id, position, type, text, required)
                values (?, 1, 'SINGLE_CHOICE', 'Согласны?', true)
                """, survey);
        no = option(single, 2, "Нет");
        yes = option(single, 1, "Да");
        second = option(multiple, 2, "Второй");
        first = option(multiple, 1, "Первый");
    }

    private long insert(String sql, Object... parameters) {
        return jdbc.queryForObject(sql + " returning id", Long.class, parameters);
    }

    private long createSurvey() {
        return insert("insert into survey (author_id, title, status) values (?, 'Опрос', 'PUBLISHED')", author);
    }

    private long option(long question, int position, String label) {
        return insert("insert into answer_option (question_id, position, text) values (?, ?, ?)",
                question, position, label);
    }

    private ResponseAnswer choose(long question, long option) {
        return new ResponseAnswer(question, option, null);
    }

    private ResponseAnswer write(long question, String value) {
        return new ResponseAnswer(question, null, value);
    }

    private int count() {
        return jdbc.queryForObject("select count(*) from submission where survey_id = ?", Integer.class, survey);
    }

    @Test
    void openingDoesNotSubmitAndUsesAuthorOrder() {
        ResponseSurvey form = service.open(survey, access).form();
        assertThat(form.id()).isEqualTo(survey);
        assertThat(form.title()).isEqualTo("Опрос");
        assertThat(form.questions()).extracting(ResponseSurvey.Question::id).containsExactly(single, multiple, text);
        assertThat(form.questions().getFirst().required()).isTrue();
        assertThat(form.questions().getFirst().options()).extracting(ResponseSurvey.Option::id)
                .containsExactly(yes, no);
        assertThat(form.questions().get(1).allowOther()).isTrue();
        assertThat(form.questions().get(1).options()).extracting(ResponseSurvey.Option::id)
                .containsExactly(first, second);
        assertThat(form.questions().getLast().options()).isEmpty();
        assertThat(count()).isZero();
    }

    @Test
    void storesAllRowsAndAcceptsRetryAfterLastAttemptWithoutChangingAnswers() {
        Attempt attempt = service.open(survey, access);
        List<ResponseAnswer> answers = List.of(choose(single, yes), choose(multiple, first),
                choose(multiple, second), write(multiple, "Другое"), write(text, "Причина"));
        long id = service.submit(attempt, access, answers);
        access.exhausted = true;
        assertThat(service.submit(attempt, access, answers.reversed())).isEqualTo(id);
        assertThatThrownBy(() -> service.submit(attempt, access, List.of(choose(single, no))))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("другие ответы");
        assertThat(count()).isOne();
        assertThat(jdbc.queryForMap("select respondent_key, user_id, is_test from submission where id = ?", id))
                .containsEntry("respondent_key", "browser").containsEntry("user_id", null)
                .containsEntry("is_test", false);
        assertThat(jdbc.query("select * from answer where submission_id = ?", (row, index) ->
                new ResponseAnswer(row.getLong("question_id"), row.getObject("option_id", Long.class),
                        row.getString("text_value")), id)).containsExactlyInAnyOrderElementsOf(answers);
    }

    @Test
    void closedSurveyConfirmsOnlyTheSameRespondentAndUnchangedAnswers() {
        Attempt sent = service.open(survey, access);
        Attempt unsent = service.open(survey, access);
        List<ResponseAnswer> answers = List.of(choose(single, yes), choose(multiple, first));
        long id = service.submit(sent, access, answers);
        jdbc.update("update survey set status = 'CLOSED' where id = ?", survey);
        access.exhausted = true;

        assertThat(service.submit(sent, access, answers.reversed())).isEqualTo(id);
        assertThatThrownBy(() -> service.submit(unsent, access, answers))
                .isInstanceOf(SurveyUnavailableException.class).hasMessage(SurveyDenial.CLOSED.message());
        assertThatThrownBy(() -> service.submit(sent, access, List.of(choose(single, no))))
                .hasMessageContaining("другие ответы");
        List<ResponseAnswer> duplicate = List.of(choose(single, yes), choose(multiple, first), choose(multiple, first));
        assertThatThrownBy(() -> service.submit(sent, access, duplicate)).isInstanceOf(IllegalArgumentException.class);
        TestAccess stranger = new TestAccess(new Respondent("other", null));
        assertThatThrownBy(() -> service.submit(sent, stranger, answers)).isInstanceOf(SecurityException.class);
        jdbc.update("update survey set access_mode = 'AUTHENTICATED' where id = ?", survey);
        assertThatThrownBy(() -> service.submit(sent, access, answers)).isInstanceOf(SecurityException.class);
        assertThat(count()).isOne();
        assertThat(jdbc.queryForObject("select count(*) from answer where submission_id = ?", Integer.class, id))
                .isEqualTo(2);
    }

    @Test
    void retryRejectsCorruptOrUnrelatedStoredSubmission() {
        Attempt sent = service.open(survey, access);
        List<ResponseAnswer> answers = List.of(choose(single, yes));
        long id = service.submit(sent, access, answers);
        jdbc.update("update survey set status = 'CLOSED' where id = ?", survey);
        jdbc.update("insert into answer (submission_id, question_id, option_id) values (?, ?, ?)", id, single, yes);
        assertThatThrownBy(() -> service.submit(sent, access, answers)).hasMessageContaining("другие ответы");
        jdbc.update("update submission set user_id = ? where id = ?", author, id);
        assertThatThrownBy(() -> service.submit(sent, access, answers)).hasMessageContaining("уже занят");
        jdbc.update("update submission set user_id = null, is_test = true where id = ?", id);
        assertThatThrownBy(() -> service.submit(sent, access, answers)).hasMessageContaining("уже занят");
        jdbc.update("update submission set is_test = false, survey_id = ? where id = ?", createSurvey(), id);
        assertThatThrownBy(() -> service.submit(sent, access, answers)).hasMessageContaining("уже занят");
    }

    @Test
    void twoIndependentFormsWithIdenticalAnswersAreDifferentAttempts() {
        List<ResponseAnswer> answers = List.of(choose(single, yes));
        long one = service.submit(service.open(survey, access), access, answers);
        long two = service.submit(service.open(survey, access), access, answers);
        assertThat(two).isNotEqualTo(one);
        assertThat(count()).isEqualTo(2);
    }

    @Test
    void simultaneousRetriesSaveOneSubmissionAndOneAnswer() throws Exception {
        Attempt attempt = service.open(survey, access);
        long id = submitConcurrently(attempt);
        jdbc.update("update survey set status = 'CLOSED' where id = ?", survey);
        assertThat(submitConcurrently(attempt)).isEqualTo(id);
    }

    private long submitConcurrently(Attempt attempt) throws Exception {
        CyclicBarrier start = new CyclicBarrier(2);
        try (var executor = Executors.newFixedThreadPool(2)) {
            Callable<Long> submit = () -> {
                start.await(TIMEOUT_SECONDS, TimeUnit.SECONDS);
                return service.submit(attempt, access, List.of(choose(single, yes)));
            };
            var one = executor.submit(submit);
            var two = executor.submit(submit);
            long id = one.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            assertThat(two.get(TIMEOUT_SECONDS, TimeUnit.SECONDS)).isEqualTo(id);
            assertThat(count()).isOne();
            assertThat(jdbc.queryForObject("select count(*) from answer where submission_id = ?", Integer.class, id))
                    .isOne();
            return id;
        }
    }

    @Test
    void rejectsForeignIdsInvalidCardinalityAndMissingRequiredAnswers() {
        long foreign = insert("insert into question (survey_id, position, type, text) values (?, 1, 'TEXT', 'X')",
                createSurvey());
        Attempt attempt = service.open(survey, access);
        ResponseAnswer ok = choose(single, yes);
        List<List<ResponseAnswer>> invalid = List.of(
                List.of(),
                List.of(ok, write(foreign, "текст")),
                List.of(choose(single, first)),
                List.of(ok, choose(single, no)),
                List.of(write(single, "Другое")),
                List.of(ok, choose(multiple, first), choose(multiple, first)),
                List.of(ok, write(multiple, "А"), write(multiple, "Б")),
                List.of(ok, choose(text, yes)),
                List.of(ok, write(text, "А"), write(text, "Б")));
        for (List<ResponseAnswer> answers : invalid) {
            assertThatThrownBy(() -> service.submit(attempt, access, answers))
                    .isInstanceOf(IllegalArgumentException.class);
        }
        assertThatThrownBy(() -> write(text, " ")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ResponseAnswer(single, yes, "текст")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ResponseAnswer(single, null, null)).isInstanceOf(IllegalArgumentException.class);
        assertThat(count()).isZero();
    }

    @Test
    void rejectsNullAnswerBeforeWritingAndAllowsCorrectedRetry() {
        Attempt attempt = service.open(survey, access);
        ResponseAnswer valid = choose(single, yes);
        List<ResponseAnswer> malformed = Arrays.asList(valid, null);

        assertThatThrownBy(() -> service.submit(attempt, access, null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.submit(attempt, access, malformed))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(count()).isZero();

        long id = service.submit(attempt, access, List.of(valid));
        assertThat(service.submit(attempt, access, List.of(valid))).isEqualTo(id);
        assertThat(count()).isOne();
    }

    @Test
    void allOptionalQuestionsMayBeSkipped() {
        jdbc.update("update question set required = false where id = ?", single);
        Attempt attempt = service.open(survey, access);
        long id = service.submit(attempt, access, List.of());
        assertThat(service.submit(attempt, access, List.of())).isEqualTo(id);
        assertThat(count()).isOne();
        assertThat(jdbc.queryForObject("select count(*) from answer where submission_id = ?", Integer.class, id))
                .isZero();
    }

    @Test
    void failedDatabaseWriteRollsBackAndAllowsRetry() {
        Attempt attempt = service.open(survey, access);
        assertThatThrownBy(() -> service.submit(attempt, access,
                List.of(choose(single, yes), write(text, "invalid\0value")))).isInstanceOf(DataAccessException.class);
        assertThat(count()).isZero();
        service.submit(attempt, access, List.of(choose(single, yes)));
        assertThat(count()).isOne();
    }

    @Test
    void checksIdentityAndPermissionAgainBeforeSaving() {
        Attempt attempt = service.open(survey, access);
        TestAccess stranger = new TestAccess(new Respondent("other", null));
        List<ResponseAnswer> answers = List.of(choose(single, yes));
        assertThatThrownBy(() -> service.submit(attempt, stranger, answers)).isInstanceOf(SecurityException.class);
        access.exhausted = true;
        assertThatThrownBy(() -> service.submit(attempt, access, answers)).hasMessage("Нет попыток");
        assertThatThrownBy(() -> service.open(survey, access)).hasMessage("Нет попыток");
        assertThat(count()).isZero();
    }

    @Test
    void authenticatedSurveyRequiresAndStoresTrustedUser() {
        jdbc.update("update survey set access_mode = 'AUTHENTICATED' where id = ?", survey);
        assertThatThrownBy(() -> service.open(survey, access)).isInstanceOf(SecurityException.class);
        TestAccess signedIn = new TestAccess(new Respondent("account", author));
        long id = service.submit(service.open(survey, signedIn), signedIn, List.of(choose(single, no)));
        assertThat(jdbc.queryForObject("select user_id from submission where id = ?", Long.class, id))
                .isEqualTo(author);
    }

    @Test
    void rejectsStaleQuestionsAndUnpublishedSurveys() {
        Attempt attempt = service.open(survey, access);
        List<ResponseAnswer> answers = List.of(choose(single, yes));
        jdbc.update("update answer_option set text = 'Изменено' where id = ?", yes);
        assertThatThrownBy(() -> service.submit(attempt, access, answers)).hasMessageContaining("изменились");
        jdbc.update("update survey set status = 'CLOSED' where id = ?", survey);
        assertThatThrownBy(() -> service.submit(attempt, access, answers))
                .isInstanceOf(SurveyUnavailableException.class).hasMessage(SurveyDenial.CLOSED.message());
        assertThatThrownBy(() -> service.open(survey, access))
                .isInstanceOf(SurveyUnavailableException.class).hasMessage(SurveyDenial.CLOSED.message());
        jdbc.update("update survey set status = 'DRAFT' where id = ?", survey);
        assertThatThrownBy(() -> service.open(survey, access)).isInstanceOf(SurveyUnavailableException.class)
                .hasMessage(SurveyDenial.UNPUBLISHED.message());
        assertThat(count()).isZero();
    }
}
