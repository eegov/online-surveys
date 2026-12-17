package io.github.eegov.surveys.survey;

/**
 * Удаление черновика вызвано для опубликованного или закрытого опроса.
 */
public class SurveyNotDraftException extends RuntimeException {

    public SurveyNotDraftException(Long surveyId, SurveyStatus status) {
        super("Опрос " + surveyId + " не черновик: " + status);
    }
}
