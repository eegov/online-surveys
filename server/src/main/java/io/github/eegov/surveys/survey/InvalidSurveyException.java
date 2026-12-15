package io.github.eegov.surveys.survey;

/**
 * Данные опроса не проходят проверку. Сообщение можно показать пользователю.
 */
public class InvalidSurveyException extends RuntimeException {

    public InvalidSurveyException(String message) {
        super(message);
    }
}
