package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.submission.SubmissionAccess.Respondent;
import io.github.eegov.surveys.survey.AccessMode;
import io.github.eegov.surveys.survey.AnswerOption;
import io.github.eegov.surveys.survey.Question;
import io.github.eegov.surveys.survey.Survey;
import io.github.eegov.surveys.survey.SurveyStatus;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
class SubmissionService {

    private final EntityManager entities;
    private final JdbcTemplate jdbc;

    SubmissionService(EntityManager entities, JdbcTemplate jdbc) {
        this.entities = entities;
        this.jdbc = jdbc;
    }

    static final class Attempt {
        private final long id;
        private final Respondent respondent;
        private final ResponseSurvey form;

        private Attempt(long id, Respondent respondent, ResponseSurvey form) {
            this.id = id;
            this.respondent = respondent;
            this.form = form;
        }

        boolean test() {
            return respondent.test();
        }

        ResponseSurvey form() {
            return form;
        }
    }

    @Transactional
    public Attempt open(long surveyId, SubmissionAccess access) {
        Survey survey = entities.find(Survey.class, surveyId, LockModeType.PESSIMISTIC_READ);
        requireAvailable(survey, false);
        Respondent respondent = identify(survey, access);
        access.requireNewAttempt(survey, respondent);
        long id = jdbc.queryForObject("select nextval(pg_get_serial_sequence('submission', 'id'))", Long.class);
        return new Attempt(id, respondent, form(survey));
    }

    @Transactional
    public long submit(Attempt attempt, SubmissionAccess access, List<ResponseAnswer> answers) {
        Survey survey = entities.find(Survey.class, attempt.form.id(), LockModeType.PESSIMISTIC_WRITE);
        Submission saved = entities.find(Submission.class, attempt.id);
        requireAvailable(survey, saved != null);
        Respondent respondent = identify(survey, access);
        if (!attempt.respondent.equals(respondent)) {
            throw new SecurityException("Прохождение принадлежит другому респонденту");
        }
        if (answers == null || answers.stream().anyMatch(Objects::isNull)) {
            throw new IllegalArgumentException("Некорректный список ответов");
        }
        List<ResponseAnswer> values = List.copyOf(answers);
        ResponseSurvey current = form(survey);
        if (!current.questions().equals(attempt.form.questions())) {
            throw new IllegalStateException("Вопросы изменились. Откройте опрос заново");
        }
        current.validate(values);
        if (saved != null) {
            verifyRetry(attempt, saved, values);
            return attempt.id;
        }
        access.requireNewAttempt(survey, respondent);
        jdbc.update("""
                insert into submission (id, survey_id, respondent_key, user_id, is_test)
                values (?, ?, ?, ?, ?)
                """, attempt.id, survey.getId(), respondent.key(), respondent.userId(), respondent.test());
        jdbc.batchUpdate("""
                insert into answer (submission_id, question_id, option_id, text_value)
                values (?, ?, ?, ?)
                """, values.stream().map(value -> new Object[] {
                    attempt.id, value.questionId(), value.optionId(), value.textValue()
                }).toList());
        return attempt.id;
    }

    private void verifyRetry(Attempt attempt, Submission saved, List<ResponseAnswer> values) {
        Long userId = saved.getUser() == null ? null : saved.getUser().getId();
        if (!saved.getSurvey().getId().equals(attempt.form.id())
                || !Objects.equals(userId, attempt.respondent.userId())
                || !saved.getRespondentKey().equals(attempt.respondent.key())
                || saved.isTest() != attempt.respondent.test()) {
            throw new IllegalStateException("Номер прохождения уже занят");
        }
        List<ResponseAnswer> previous = jdbc.query("""
                select question_id, option_id, text_value from answer where submission_id = ?
                """, (row, index) -> new ResponseAnswer(row.getLong("question_id"),
                row.getObject("option_id", Long.class), row.getString("text_value")), attempt.id);
        if (previous.size() != values.size() || !Set.copyOf(previous).equals(Set.copyOf(values))) {
            throw new AnswersAlreadySubmittedException();
        }
    }

    private void requireAvailable(Survey survey, boolean retry) {
        if (survey == null || survey.getStatus() == SurveyStatus.DRAFT) {
            throw new SurveyUnavailableException(SurveyDenial.UNPUBLISHED);
        }
        if (survey.getStatus() == SurveyStatus.CLOSED && !retry) {
            throw new SurveyUnavailableException(SurveyDenial.CLOSED);
        }
    }

    private Respondent identify(Survey survey, SubmissionAccess access) {
        Respondent respondent = access.requireRespondent(survey);
        if (survey.getAccessMode() == AccessMode.AUTHENTICATED && respondent.userId() == null) {
            throw new LoginRequiredException();
        }
        return respondent;
    }

    private ResponseSurvey form(Survey survey) {
        List<Question> questions = entities.createQuery("""
                select q from Question q where q.survey = :survey order by q.position, q.id
                """, Question.class).setParameter("survey", survey).getResultList();
        Map<Long, List<ResponseSurvey.Option>> options = entities.createQuery("""
                select o from AnswerOption o where o.question.survey = :survey order by o.position, o.id
                """, AnswerOption.class).setParameter("survey", survey).getResultList().stream()
                .collect(Collectors.groupingBy(o -> o.getQuestion().getId(),
                        Collectors.mapping(o -> new ResponseSurvey.Option(o.getId(), o.getText()),
                                Collectors.toUnmodifiableList())));
        return new ResponseSurvey(survey.getId(), survey.getTitle(), survey.getDescription(),
                questions.stream().map(q -> new ResponseSurvey.Question(q.getId(), q.getText(), q.getType(),
                        q.isRequired(), q.isAllowOther(), options.getOrDefault(q.getId(), List.of()))).toList());
    }
}
