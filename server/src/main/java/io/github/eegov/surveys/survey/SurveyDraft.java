package io.github.eegov.surveys.survey;

import java.time.Instant;

/**
 * Черновик опроса, как его видит автор.
 */
public record SurveyDraft(Long id, String title, String description, Instant createdAt, AccessMode accessMode,
        Integer attemptLimit) {

    static SurveyDraft of(Survey survey) {
        return new SurveyDraft(survey.getId(), survey.getTitle(), survey.getDescription(),
                survey.getCreatedAt(), survey.getAccessMode(), survey.getAttemptLimit());
    }
}
