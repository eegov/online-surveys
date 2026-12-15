package io.github.eegov.surveys.survey;

/**
 * Операция над черновиком вызвана для опубликованного или закрытого опроса.
 */
public class SurveyNotDraftException extends RuntimeException {

    public SurveyNotDraftException(Long surveyId, SurveyStatus status) {
        super("Опрос " + surveyId + " не черновик: " + status);
    }
}
