package io.github.eegov.surveys.submission;

/** Тестовое прохождение запросил не автор опроса. */
class NotSurveyAuthorException extends SecurityException {

    NotSurveyAuthorException() {
        super("Тестовое прохождение доступно только автору опроса");
    }
}
