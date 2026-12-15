package io.github.eegov.surveys.survey;

/**
 * Вопрос или вариант ответа не прошёл проверку. Сообщение предназначено пользователю.
 */
public class InvalidQuestionException extends RuntimeException {

    public InvalidQuestionException(String message) {
        super(message);
    }
}
