package io.github.eegov.surveys.submission;

import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище сущности {@link Submission}.
 */
public interface SubmissionRepository extends JpaRepository<Submission, Long> {
}
