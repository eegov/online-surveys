package io.github.eegov.surveys.survey;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище сущности {@link Question}.
 */
public interface QuestionRepository extends JpaRepository<Question, Long> {

    /** Вопросы опроса в заданном автором порядке. */
    List<Question> findBySurveyIdOrderByPositionAscIdAsc(Long surveyId);
}
