package io.github.eegov.surveys.survey;

import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище сущности {@link Survey}.
 */
public interface SurveyRepository extends JpaRepository<Survey, Long> {

    /** Опрос с данным идентификатором, если его автор {@code authorId}. */
    Optional<Survey> findByIdAndAuthorId(Long id, Long authorId);
}
