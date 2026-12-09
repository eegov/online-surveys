package io.github.eegov.surveys.submission;

import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище сущности {@link Answer}.
 */
public interface AnswerRepository extends JpaRepository<Answer, Long> {
}
