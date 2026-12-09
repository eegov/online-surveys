package io.github.eegov.surveys.survey;

import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище сущности {@link AnswerOption}.
 */
public interface AnswerOptionRepository extends JpaRepository<AnswerOption, Long> {
}
