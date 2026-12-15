package io.github.eegov.surveys.survey;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище сущности {@link AnswerOption}.
 */
public interface AnswerOptionRepository extends JpaRepository<AnswerOption, Long> {

    /** Варианты вопроса в заданном автором порядке. */
    List<AnswerOption> findByQuestionIdOrderByPositionAscIdAsc(Long questionId);

    /** Варианты всех вопросов опроса одним запросом, каждый вопрос в заданном автором порядке. */
    List<AnswerOption> findByQuestionSurveyIdOrderByPositionAscIdAsc(Long surveyId);
}
