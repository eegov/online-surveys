package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.common.ErrorResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/**
 * Ошибки операций публикации опроса в формате {@link ErrorResponse}. Действует только для
 * {@link SurveyPublicationController} и проверяется раньше общего {@code ApiExceptionHandler}: иначе его обработчик
 * любого исключения превратил бы 404 и 409 публикации в 500.
 */
@RestControllerAdvice(assignableTypes = SurveyPublicationController.class)
@Order(Ordered.HIGHEST_PRECEDENCE)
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
