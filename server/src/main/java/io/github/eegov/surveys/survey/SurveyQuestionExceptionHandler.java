package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.common.ErrorResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/**
 * Ошибки HTTP-операций над вопросами и вариантами ответа в формате {@link ErrorResponse}.
 * Действует только для {@link SurveyQuestionController} и проверяется раньше общего
 * {@code ApiExceptionHandler} (ONL-23), сохраняя единые коды и тексты ошибок.
 */
@RestControllerAdvice(assignableTypes = SurveyQuestionController.class)
@Order(Ordered.HIGHEST_PRECEDENCE)
public class SurveyQuestionExceptionHandler {

    @ExceptionHandler(SurveyContentNotFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)
    public ErrorResponse notFound() {
        return new ErrorResponse("NOT_FOUND", "Ресурс не найден");
    }

    @ExceptionHandler(InvalidQuestionException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ErrorResponse invalidQuestion(InvalidQuestionException e) {
        return new ErrorResponse("VALIDATION_ERROR", e.getMessage());
    }

    @ExceptionHandler(SurveyContentLockedException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public ErrorResponse locked() {
        return new ErrorResponse("SURVEY_NOT_DRAFT", "Изменять вопросы и варианты можно только у черновика");
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class})
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ErrorResponse badRequest() {
        return new ErrorResponse("VALIDATION_ERROR", "Некорректный формат запроса");
    }
}
