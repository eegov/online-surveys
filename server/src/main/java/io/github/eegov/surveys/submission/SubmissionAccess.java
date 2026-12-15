package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.survey.Survey;

interface SubmissionAccess {

    Respondent requireRespondent(Survey survey);

    void requireNewAttempt(Survey survey, Respondent respondent);

    /**
     * Респондент попытки.
     *
     * @param key    значение {@code respondent_key}
     * @param userId значение {@code user_id}
     * @param test   значение {@code is_test}: тестовое прохождение автора
     */
    record Respondent(String key, Long userId, boolean test) {
        public Respondent {
            if (key == null || key.isBlank()) {
                throw new IllegalArgumentException("Не задана метка респондента");
            }
        }

        public Respondent(String key, Long userId) {
            this(key, userId, false);
        }
    }
}
