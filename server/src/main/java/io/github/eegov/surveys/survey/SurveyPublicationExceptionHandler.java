package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.common.ErrorResponse;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/**
 * Ошибки операций публикации опроса в формате {@link ErrorResponse}.
 * Действует только для {@link SurveyPublicationController}: сквозная обработка ошибок относится к отдельной задаче.
 */
@RestControllerAdvice(assignableTypes = SurveyPublicationController.class)
public class SurveyPublicationExceptionHandler {

    @ExceptionHandler(SurveyPublicationNotFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)
    public ErrorResponse notFound() {
        return new ErrorResponse("SURVEY_NOT_FOUND", "Опрос не найден");
    }

    @ExceptionHandler(InvalidSurveyStateException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public ErrorResponse invalidState(InvalidSurveyStateException e) {
        return new ErrorResponse("INVALID_SURVEY_STATE", e.getMessage());
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ErrorResponse invalidSurveyId() {
        return new ErrorResponse("VALIDATION_ERROR", "Некорректный идентификатор опроса");
    }
}
