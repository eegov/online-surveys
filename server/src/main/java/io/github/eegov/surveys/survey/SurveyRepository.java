package io.github.eegov.surveys.survey;

import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище сущности {@link Survey}.
 */
public interface SurveyRepository extends JpaRepository<Survey, Long> {
}
