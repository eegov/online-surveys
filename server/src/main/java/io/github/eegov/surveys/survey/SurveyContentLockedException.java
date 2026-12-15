package io.github.eegov.surveys.survey;

/**
 * Состав вопросов и вариантов меняется только у черновика, а опрос уже опубликован или закрыт.
 */
public class SurveyContentLockedException extends RuntimeException {

    public SurveyContentLockedException(Long surveyId, SurveyStatus status) {
        super("Вопросы опроса " + surveyId + " в состоянии " + status + " не меняются");
    }
}
