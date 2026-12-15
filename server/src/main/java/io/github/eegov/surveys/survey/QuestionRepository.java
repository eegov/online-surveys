package io.github.eegov.surveys.survey;

import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

/**
 * Хранилище сущности {@link Question}.
 */
public interface QuestionRepository extends JpaRepository<Question, Long> {

    /** Вопросы опроса в заданном автором порядке. */
    List<Question> findBySurveyIdOrderByPositionAscIdAsc(Long surveyId);

    /** Опрос вопроса; сам вопрос в контекст постоянства не загружается. */
    @Query("select q.survey.id from Question q where q.id = :questionId")
    Optional<Long> findSurveyIdById(Long questionId);
}
