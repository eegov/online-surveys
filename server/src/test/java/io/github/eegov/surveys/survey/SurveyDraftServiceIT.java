package io.github.eegov.surveys.survey;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.submission.Submission;
import io.github.eegov.surveys.submission.SubmissionRepository;
import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Черновики опроса на настоящем PostgreSQL. Каждый вызов сервиса идёт в своей транзакции и фиксируется,
 * поэтому повторное чтение и проверки SQL-запросами видят то, что действительно сохранено в базе.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class SurveyDraftServiceIT {

    private static final String EMOJI = "\uD83D\uDE00";

    /** Сдвиг, дающий идентификатор, которого нет в базе. */
    private static final long MISSING_ID_OFFSET = 1000;

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @Autowired
    private SurveyDraftService drafts;

    @Autowired
    private UserRepository users;

    @Autowired
    private SurveyRepository surveys;

    @Autowired
    private QuestionRepository questions;

    @Autowired
    private AnswerOptionRepository options;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private SurveyQuestionService questionService;

    @Autowired
    private SurveyPublicationService publications;

    @Autowired
    private SubmissionRepository submissions;

    private Long alice;
    private Long bob;

    @BeforeEach
    void createAuthors() {
        // Опросы, вопросы и варианты удаляются каскадом вместе с пользователями.
        jdbcTemplate.update("delete from users");
        alice = users.save(new User("alice@example.com", "hash")).getId();
        bob = users.save(new User("bob@example.com", "hash")).getId();
    }

    @Test
    void createdDraftIsReadAgainFromDatabase() {
        SurveyDraft created = drafts.create(alice, "  Отзыв о курсе  ", "Анонимно");

        SurveyDraft read = drafts.get(alice, created.id());

        assertThat(read).isEqualTo(created);
        assertThat(read.title()).isEqualTo("Отзыв о курсе");
        assertThat(read.description()).isEqualTo("Анонимно");
        assertThat(read.createdAt()).isNotNull();
        assertThat(jdbcTemplate.queryForObject(
                "select status || ' ' || author_id from survey where id = ?", String.class, created.id()))
                .isEqualTo("DRAFT " + alice);
    }

    @Test
    void changedTitleAndDescriptionStayAfterRereading() {
        Long id = drafts.create(alice, "Старое название", "Старое описание").id();

        drafts.update(alice, id, "Новое название", "Новое описание");
        assertThat(drafts.get(alice, id).title()).isEqualTo("Новое название");
        assertThat(drafts.get(alice, id).description()).isEqualTo("Новое описание");

        drafts.update(alice, id, "Новое название", "   ");
        assertThat(drafts.get(alice, id).description()).isNull();
    }

    @Test
    void authorCannotReadChangeOrDeleteAnotherAuthorsDraft() {
        Long aliceDraft = drafts.create(alice, "Опрос Алисы", null).id();

        assertThatThrownBy(() -> drafts.get(bob, aliceDraft)).isInstanceOf(SurveyNotFoundException.class);
        assertThatThrownBy(() -> drafts.update(bob, aliceDraft, "Чужое", null))
                .isInstanceOf(SurveyNotFoundException.class);
        assertThatThrownBy(() -> drafts.delete(bob, aliceDraft)).isInstanceOf(SurveyNotFoundException.class);
        // Несуществующий опрос даёт тот же ответ, что и чужой.
        assertThatThrownBy(() -> drafts.get(bob, aliceDraft + MISSING_ID_OFFSET))
                .isInstanceOf(SurveyNotFoundException.class);

        assertThat(drafts.get(alice, aliceDraft).title()).isEqualTo("Опрос Алисы");
        Long bobDraft = drafts.create(bob, "Опрос Боба", null).id();
        assertThat(drafts.get(bob, bobDraft).title()).isEqualTo("Опрос Боба");
    }

    @Test
    void deletingDraftRemovesItsQuestionsAndOptionsOnly() {
        Long deleted = draftWithQuestion(alice, "Удаляемый");
        Long kept = draftWithQuestion(bob, "Остаётся");

        drafts.delete(alice, deleted);

        assertThat(count("select count(*) from survey where id = ?", deleted)).isZero();
        assertThat(count("select count(*) from question where survey_id = ?", deleted)).isZero();
        assertThat(count("select count(*) from answer_option o join question q on q.id = o.question_id "
                + "where q.survey_id = ?", kept)).isEqualTo(2);
        assertThat(count("select count(*) from answer_option")).isEqualTo(2);
        assertThat(count("select count(*) from question")).isEqualTo(1);
    }

    @Test
    void titleIsRequiredAndAtMost200Characters() {
        String longest = "я".repeat(SurveyDraftService.TITLE_MAX_LENGTH - 1) + EMOJI;
        Long id = drafts.create(alice, longest, null).id();
        assertThat(drafts.get(alice, id).title()).isEqualTo(longest);

        assertThatThrownBy(() -> drafts.create(alice, longest + "я", null))
                .isInstanceOf(InvalidSurveyException.class)
                .hasMessage("Название опроса должно быть не длиннее 200 символов");
        assertThatThrownBy(() -> drafts.create(alice, "   ", null))
                .isInstanceOf(InvalidSurveyException.class)
                .hasMessage("Укажите название опроса");
        assertThatThrownBy(() -> drafts.create(alice, null, null)).isInstanceOf(InvalidSurveyException.class);
        assertThatThrownBy(() -> drafts.update(alice, id, "", "Описание"))
                .isInstanceOf(InvalidSurveyException.class);

        assertThat(drafts.get(alice, id).title()).isEqualTo(longest);
        assertThat(drafts.get(alice, id).description()).isNull();
        assertThat(count("select count(*) from survey")).isEqualTo(1);
    }

    @Test
    void nonBreakingSpacesAloneCannotCreateOrOverwriteATitle() {
        assertThatThrownBy(() -> drafts.create(alice, "\u00A0", null))
                .isInstanceOf(InvalidSurveyException.class).hasMessage("Укажите название опроса");
        Long id = drafts.create(alice, "Опрос", "Описание").id();
        assertThatThrownBy(() -> drafts.update(alice, id, "\t\u00A0 \u202F\u2007", null))
                .isInstanceOf(InvalidSurveyException.class).hasMessage("Укажите название опроса");
        assertThat(drafts.get(alice, id).title()).isEqualTo("Опрос");
        assertThat(drafts.get(alice, id).description()).isEqualTo("Описание");
        assertThat(count("select count(*) from survey")).isOne();
    }

    @Test
    void trimsOnlyTitleEdgesBeforeCheckingCodePointLimit() {
        String longest = EMOJI.repeat(SurveyDraftService.TITLE_MAX_LENGTH);
        Long id = drafts.create(alice, "\u00A0 " + longest + "\u202F", "\u00A0").id();
        assertThat(drafts.get(alice, id).title()).isEqualTo(longest);
        assertThat(drafts.get(alice, id).description()).isEqualTo("\u00A0");
        assertThatThrownBy(() -> drafts.update(alice, id, "\u00A0" + longest + "я ", null))
                .isInstanceOf(InvalidSurveyException.class).hasMessageContaining("200");
        drafts.update(alice, id, " \u00A0Опрос\u00A0  1\u2007\t", null);
        assertThat(drafts.get(alice, id).title()).isEqualTo("Опрос\u00A0  1");
    }

    @Test
    void publishedAndClosedSurveysChangeOnlyTitleAndDescriptionAndAreNotDeleted() {
        for (SurveyStatus status : new SurveyStatus[] {SurveyStatus.PUBLISHED, SurveyStatus.CLOSED}) {
            Survey survey = new Survey(users.getReferenceById(alice), "Не черновик");
            survey.setDescription("Старое описание");
            survey.setStatus(status);
            survey.setAccessMode(AccessMode.AUTHENTICATED);
            survey.setAttemptLimit(2);
            survey.setPublicId("public_" + status.name().toLowerCase() + "_0123456789");
            Long id = surveys.save(survey).getId();
            String before = "select status, access_mode, attempt_limit, public_id, author_id, created_at"
                    + " from survey where id = ?";
            Map<String, Object> kept = jdbcTemplate.queryForMap(before, id);

            assertThat(drafts.get(alice, id).title()).isEqualTo("Не черновик");
            SurveyDraft updated = drafts.update(alice, id, "  Исправленное название ", " ");
            assertThat(updated.title()).isEqualTo("Исправленное название");
            assertThat(updated.description()).isNull();
            assertThat(drafts.get(alice, id)).isEqualTo(updated);
            assertThatThrownBy(() -> drafts.update(alice, id, " ", null)).isInstanceOf(InvalidSurveyException.class);
            assertThatThrownBy(() -> drafts.get(bob, id)).isInstanceOf(SurveyNotFoundException.class);
            assertThatThrownBy(() -> drafts.update(bob, id, "Чужое", null))
                    .isInstanceOf(SurveyNotFoundException.class);
            assertThatThrownBy(() -> drafts.delete(alice, id)).isInstanceOf(SurveyNotDraftException.class);

            assertThat(jdbcTemplate.queryForMap(before, id)).isEqualTo(kept);
            assertThat(jdbcTemplate.queryForObject(
                    "select title || '|' || coalesce(description, '-') from survey where id = ?", String.class, id))
                    .isEqualTo("Исправленное название|-");
        }
    }

    @Test
    void publishedSurveyWithRealSubmissionChangesTextButNotContentAndCanStillBeClosed() {
        Long id = drafts.create(alice, "До публикации", "Описание").id();
        SurveyQuestion question = questionService.addQuestion(alice, id, QuestionType.SINGLE_CHOICE, "Вопрос",
                List.of("Да", "Нет"));
        SurveyPublication published = publications.publish(alice, id);
        submissions.saveAndFlush(new Submission(surveys.findById(id).orElseThrow(), "guest-cookie", null, false));

        SurveyDraft updated = drafts.update(alice, id, "После публикации", "Уточнённое описание");

        assertThat(updated.title()).isEqualTo("После публикации");
        assertThatThrownBy(() -> questionService.addQuestion(alice, id, QuestionType.MULTIPLE_CHOICE, "Ещё",
                List.of("А", "Б")))
                .isInstanceOf(SurveyContentLockedException.class);
        assertThatThrownBy(() -> questionService.updateQuestion(alice, id, question.id(),
                QuestionType.SINGLE_CHOICE, "Другой текст")).isInstanceOf(SurveyContentLockedException.class);
        assertThatThrownBy(() -> drafts.delete(alice, id)).isInstanceOf(SurveyNotDraftException.class);
        assertThat(publications.getPublication(alice, id)).isEqualTo(published);

        SurveyPublication closed = publications.close(alice, id);
        assertThat(closed.status()).isEqualTo(SurveyStatus.CLOSED);
        assertThat(closed.publicId()).isEqualTo(published.publicId());
        assertThat(drafts.update(alice, id, "После закрытия", null).title()).isEqualTo("После закрытия");
        assertThat(publications.getPublication(alice, id)).isEqualTo(closed);
        assertThat(jdbcTemplate.queryForObject(
                "select count(*) || ' ' || min(text) from question where survey_id = ?", String.class, id))
                .isEqualTo("1 Вопрос");
        assertThat(jdbcTemplate.queryForObject("select count(*) from submission where survey_id = ?",
                Long.class, id)).isOne();
    }

    @Test
    void draftCannotBeCreatedForUnknownAuthor() {
        assertThatThrownBy(() -> drafts.create(bob + MISSING_ID_OFFSET, "Опрос", null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(count("select count(*) from survey")).isZero();
    }

    private Long draftWithQuestion(Long author, String title) {
        Long id = drafts.create(author, title, null).id();
        Question question = questions.save(
                new Question(surveys.getReferenceById(id), 1, QuestionType.SINGLE_CHOICE, "Вопрос"));
        options.save(new AnswerOption(question, 1, "Да"));
        options.save(new AnswerOption(question, 2, "Нет"));
        return id;
    }

    private long count(String sql, Object... args) {
        return jdbcTemplate.queryForObject(sql, Long.class, args);
    }
}
