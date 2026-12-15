package io.github.eegov.surveys.survey;

import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

/**
 * Хранилище сущности {@link AnswerOption}.
 */
public interface AnswerOptionRepository extends JpaRepository<AnswerOption, Long> {

    /** Варианты вопроса в заданном автором порядке. */
    List<AnswerOption> findByQuestionIdOrderByPositionAscIdAsc(Long questionId);

    /** Варианты всех вопросов опроса одним запросом, каждый вопрос в заданном автором порядке. */
    List<AnswerOption> findByQuestionSurveyIdOrderByPositionAscIdAsc(Long surveyId);

    /** Опрос варианта; сам вариант в контекст постоянства не загружается. */
    @Query("select o.question.survey.id from AnswerOption o where o.id = :optionId")
    Optional<Long> findSurveyIdById(Long optionId);
}
