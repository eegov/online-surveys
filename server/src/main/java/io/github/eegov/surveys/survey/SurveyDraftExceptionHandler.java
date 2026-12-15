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
 * Ошибки HTTP-операций над черновиками опроса в формате {@link ErrorResponse}.
 * Действует только для {@link SurveyDraftController} и проверяется раньше общего {@code ApiExceptionHandler}
 * (ONL-23), сохраняя единые коды и тексты ошибок.
 */
@RestControllerAdvice(assignableTypes = SurveyDraftController.class)
@Order(Ordered.HIGHEST_PRECEDENCE)
public class SurveyDraftExceptionHandler {

    @ExceptionHandler(DraftSessionChangedException.class)
    @ResponseStatus(HttpStatus.PRECONDITION_FAILED)
    public ErrorResponse sessionChanged() {
        return new ErrorResponse("SESSION_CHANGED", "Аккаунт изменился");
    }

    @ExceptionHandler(SurveyNotFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)
    public ErrorResponse notFound() {
        return new ErrorResponse("NOT_FOUND", "Опрос не найден");
    }

    @ExceptionHandler(InvalidSurveyException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ErrorResponse invalidSurvey(InvalidSurveyException e) {
        return new ErrorResponse("VALIDATION_ERROR", e.getMessage());
    }

    @ExceptionHandler(SurveySettingsLockedException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public ErrorResponse settingsLocked() {
        return new ErrorResponse("SURVEY_SETTINGS_LOCKED", "Настройки доступа можно менять только у черновика");
    }

    @ExceptionHandler(SurveyNotDraftException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public ErrorResponse notDraft() {
        return new ErrorResponse("SURVEY_NOT_DRAFT", "Удалять можно только черновики");
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class})
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ErrorResponse badRequest() {
        return new ErrorResponse("VALIDATION_ERROR", "Некорректный формат запроса");
    }
}
