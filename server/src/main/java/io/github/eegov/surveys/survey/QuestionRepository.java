package io.github.eegov.surveys.survey;

import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище сущности {@link Question}.
 */
public interface QuestionRepository extends JpaRepository<Question, Long> {
}
