package io.github.eegov.surveys;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.submission.Answer;
import io.github.eegov.surveys.submission.AnswerRepository;
import io.github.eegov.surveys.submission.Submission;
import io.github.eegov.surveys.submission.SubmissionRepository;
import io.github.eegov.surveys.survey.AccessMode;
import io.github.eegov.surveys.survey.AnswerOption;
import io.github.eegov.surveys.survey.AnswerOptionRepository;
import io.github.eegov.surveys.survey.Question;
import io.github.eegov.surveys.survey.QuestionRepository;
import io.github.eegov.surveys.survey.QuestionType;
import io.github.eegov.surveys.survey.Survey;
import io.github.eegov.surveys.survey.SurveyRepository;
import io.github.eegov.surveys.survey.SurveyStatus;
import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Интеграционный тест структуры хранения: схема из миграции Flyway на настоящем PostgreSQL.
 * Каждая сущность сохраняется и читается заново из базы (после flush и очистки контекста),
 * удаление опроса проверяется SQL-запросом, чтобы проверять каскад базы данных, а не Hibernate.
 * Каждый тест выполняется в транзакции, которая откатывается в конце.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@Transactional
class DataModelIT {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private JdbcTemplate jdbcTemplate;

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
    private AnswerRepository answers;

    @Test
    void userIsSavedAndRead() {
        User saved = users.save(new User("author@example.com", "hash"));
        reloadFromDatabase();

        User read = users.findByEmail("author@example.com").orElseThrow();
        assertThat(read.getId()).isEqualTo(saved.getId());
        assertThat(read.getPasswordHash()).isEqualTo("hash");
        assertThat(read.getCreatedAt()).isNotNull();
    }

    @Test
    void surveyIsSavedAndRead() {
        Survey survey = new Survey(newUser("a@example.com"), "Опрос");
        survey.setDescription("Описание");
        survey.setStatus(SurveyStatus.PUBLISHED);
        survey.setAccessMode(AccessMode.AUTHENTICATED);
        survey.setAttemptLimit(2);
        Long id = surveys.save(survey).getId();
        reloadFromDatabase();

        Survey read = surveys.findById(id).orElseThrow();
        assertThat(read.getTitle()).isEqualTo("Опрос");
        assertThat(read.getDescription()).isEqualTo("Описание");
        assertThat(read.getStatus()).isEqualTo(SurveyStatus.PUBLISHED);
        assertThat(read.getAccessMode()).isEqualTo(AccessMode.AUTHENTICATED);
        assertThat(read.getAttemptLimit()).isEqualTo(2);
        assertThat(read.getAuthor().getEmail()).isEqualTo("a@example.com");
    }

    @Test
    void newSurveyIsUnlimitedOpenDraft() {
        Long id = surveys.save(new Survey(newUser("a@example.com"), "Опрос")).getId();
        reloadFromDatabase();

        Survey read = surveys.findById(id).orElseThrow();
        assertThat(read.getStatus()).isEqualTo(SurveyStatus.DRAFT);
        assertThat(read.getAccessMode()).isEqualTo(AccessMode.OPEN);
        assertThat(read.getAttemptLimit()).isNull();
    }

    @Test
    void questionIsSavedAndRead() {
        Question question = new Question(newSurvey(), 2, QuestionType.MULTIPLE_CHOICE, "Что выбрать?");
        question.setRequired(true);
        question.setAllowOther(true);
        Long id = questions.save(question).getId();
        reloadFromDatabase();

        Question read = questions.findById(id).orElseThrow();
        assertThat(read.getPosition()).isEqualTo(2);
        assertThat(read.getType()).isEqualTo(QuestionType.MULTIPLE_CHOICE);
        assertThat(read.getText()).isEqualTo("Что выбрать?");
        assertThat(read.isRequired()).isTrue();
        assertThat(read.isAllowOther()).isTrue();
    }

    @Test
    void answerOptionIsSavedAndRead() {
        Question question = newQuestion(newSurvey());
        Long id = options.save(new AnswerOption(question, 1, "Да")).getId();
        reloadFromDatabase();

        AnswerOption read = options.findById(id).orElseThrow();
        assertThat(read.getPosition()).isEqualTo(1);
        assertThat(read.getText()).isEqualTo("Да");
        assertThat(read.getQuestion().getId()).isEqualTo(question.getId());
    }

    @Test
    void submissionIsSavedAndRead() {
        User respondent = newUser("r@example.com");
        Long id = submissions.save(new Submission(newSurvey(), "user:42", respondent, true)).getId();
        reloadFromDatabase();

        Submission read = submissions.findById(id).orElseThrow();
        assertThat(read.getRespondentKey()).isEqualTo("user:42");
        assertThat(read.getUser().getId()).isEqualTo(respondent.getId());
        assertThat(read.isTest()).isTrue();
        assertThat(read.getSubmittedAt()).isNotNull();
    }

    @Test
    void answersWithOptionAndTextAreSavedAndRead() {
        Survey survey = newSurvey();
        Question question = newQuestion(survey);
        AnswerOption option = options.save(new AnswerOption(question, 1, "Да"));
        Submission submission = submissions.save(new Submission(survey, "cookie-uuid", null, false));
        Long chosenId = answers.save(Answer.ofOption(submission, option)).getId();
        Long otherId = answers.save(Answer.ofText(submission, question, "Свой вариант")).getId();
        reloadFromDatabase();

        Answer chosen = answers.findById(chosenId).orElseThrow();
        assertThat(chosen.getOption().getId()).isEqualTo(option.getId());
        assertThat(chosen.getQuestion().getId()).isEqualTo(question.getId());
        assertThat(chosen.getSubmission().getId()).isEqualTo(submission.getId());
        assertThat(chosen.getTextValue()).isNull();

        Answer other = answers.findById(otherId).orElseThrow();
        assertThat(other.getOption()).isNull();
        assertThat(other.getTextValue()).isEqualTo("Свой вариант");
    }

    @Test
    void deletingSurveyCascadesToQuestionsOptionsSubmissionsAndAnswers() {
        User author = newUser("a@example.com");
        Survey deleted = fillSurvey(new Survey(author, "Удаляемый"));
        Survey kept = fillSurvey(new Survey(author, "Остающийся"));
        entityManager.flush();

        int removed = jdbcTemplate.update("delete from survey where id = ?", deleted.getId());

        assertThat(removed).isEqualTo(1);
        assertThat(countFor(deleted.getId())).containsExactly(0, 0, 0, 0);
        assertThat(countFor(kept.getId())).containsExactly(1, 1, 1, 1);
        assertThat(jdbcTemplate.queryForObject("select count(*) from users", Integer.class)).isEqualTo(1);
    }

    @Test
    void deletingUserKeepsTheirSubmissionsToOtherSurveysWithoutAccount() {
        User respondent = newUser("r@example.com");
        Survey ownSurvey = fillSurvey(new Survey(respondent, "Свой"));
        Survey otherSurvey = newSurvey();
        Submission submission = submissions.save(new Submission(otherSurvey, "user:7", respondent, false));
        entityManager.flush();

        jdbcTemplate.update("delete from users where id = ?", respondent.getId());

        assertThat(count("select count(*) from survey where id = ?", ownSurvey.getId())).isZero();
        assertThat(jdbcTemplate.queryForMap("select user_id, respondent_key from submission where id = ?",
                submission.getId()))
                .containsEntry("user_id", null)
                .containsEntry("respondent_key", "user:7");
    }

    @Test
    void emailIsUniqueIgnoringCase() {
        newUser("Same@Example.com");

        assertThatThrownBy(() -> {
            users.save(new User("same@example.com", "hash"));
            entityManager.flush();
        }).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void attemptLimitMustBePositive() {
        Survey survey = new Survey(newUser("a@example.com"), "Опрос");
        survey.setAttemptLimit(0);

        assertThatThrownBy(() -> surveys.saveAndFlush(survey))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void textQuestionCannotAllowOther() {
        Question question = new Question(newSurvey(), 1, QuestionType.TEXT, "Ваше мнение");
        question.setAllowOther(true);

        assertThatThrownBy(() -> questions.saveAndFlush(question))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void answerNeedsOptionOrText() {
        Survey survey = newSurvey();
        Question question = newQuestion(survey);
        Submission submission = submissions.save(new Submission(survey, "cookie-uuid", null, false));

        assertThatThrownBy(() -> answers.saveAndFlush(Answer.ofText(submission, question, null)))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void answerOptionMustBelongToAnswerQuestion() {
        Survey survey = newSurvey();
        Question question = newQuestion(survey);
        AnswerOption foreignOption = options.save(new AnswerOption(newQuestion(survey), 1, "Чужой"));
        Long submissionId = submissions.save(new Submission(survey, "cookie-uuid", null, false)).getId();
        entityManager.flush();

        assertThatThrownBy(() -> jdbcTemplate.update(
                "insert into answer (submission_id, question_id, option_id) values (?, ?, ?)",
                submissionId, question.getId(), foreignOption.getId()))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void submissionHasIndexBySurveyAndRespondentKey() {
        String definition = jdbcTemplate.queryForObject(
                "select indexdef from pg_indexes where indexname = 'ix_submission_survey_respondent'",
                String.class);

        assertThat(definition).contains("ON public.submission").contains("(survey_id, respondent_key)");
    }

    private Survey fillSurvey(Survey survey) {
        surveys.save(survey);
        Question question = newQuestion(survey);
        AnswerOption option = options.save(new AnswerOption(question, 1, "Да"));
        Submission submission = submissions.save(new Submission(survey, "cookie-uuid", null, false));
        answers.save(Answer.ofOption(submission, option));
        return survey;
    }

    /** Число вопросов, вариантов, прохождений и ответов опроса. */
    private Integer[] countFor(Long surveyId) {
        return new Integer[] {
            count("select count(*) from question where survey_id = ?", surveyId),
            count("select count(*) from answer_option o join question q on q.id = o.question_id"
                    + " where q.survey_id = ?", surveyId),
            count("select count(*) from submission where survey_id = ?", surveyId),
            count("select count(*) from answer a join submission s on s.id = a.submission_id"
                    + " where s.survey_id = ?", surveyId),
        };
    }

    private Integer count(String sql, Long surveyId) {
        return jdbcTemplate.queryForObject(sql, Integer.class, surveyId);
    }

    private void reloadFromDatabase() {
        entityManager.flush();
        entityManager.clear();
    }

    private User newUser(String email) {
        return users.save(new User(email, "hash"));
    }

    private Survey newSurvey() {
        return surveys.save(new Survey(newUser("author@example.com"), "Опрос"));
    }

    private Question newQuestion(Survey survey) {
        return questions.save(new Question(survey, 1, QuestionType.SINGLE_CHOICE, "Вопрос"));
    }
}
