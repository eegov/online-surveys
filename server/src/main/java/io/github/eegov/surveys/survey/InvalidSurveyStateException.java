package io.github.eegov.surveys.survey;

/**
 * Запрошенный переход состояния опроса недопустим из его текущего состояния.
 */
public class InvalidSurveyStateException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public InvalidSurveyStateException(String message) {
        super(message);
    }
}
