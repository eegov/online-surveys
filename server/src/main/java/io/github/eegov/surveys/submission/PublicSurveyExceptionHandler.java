package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.common.ErrorResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Ошибки маршрутов респондента в формате {@link ErrorResponse}. Четыре причины недоступности опроса
 * ({@link SurveyDenial}) обрабатываются по точному типу исключения, поэтому другие отказы доступа и состояния
 * не выдаются за «нужен вход», «закрыт» или «лимит». Тексты не содержат вопросов, ответов и данных автора.
 * Стоит раньше общего {@code ApiExceptionHandler}, который ловит {@code Exception} и иначе отдал бы 500.
 */
@Order(Ordered.HIGHEST_PRECEDENCE)
@RestControllerAdvice(assignableTypes = PublicSurveyController.class)
class PublicSurveyExceptionHandler {

    @ExceptionHandler({SurveyUnavailableException.class, LoginRequiredException.class,
        AttemptLimitExceededException.class})
    ResponseEntity<ErrorResponse> denied(RuntimeException error) {
        SurveyDenial denial = SurveyDenial.of(error).orElseThrow(() -> error);
        return ResponseEntity.status(denial.status()).body(denial.response());
    }

    @ExceptionHandler(FormExpiredException.class)
    @ResponseStatus(HttpStatus.GONE)
    ErrorResponse expired() {
        return new ErrorResponse("FORM_EXPIRED", "Форма устарела. Откройте опрос заново");
    }

    @ExceptionHandler(AnswersAlreadySubmittedException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    ErrorResponse alreadySubmitted() {
        return new ErrorResponse("ANSWERS_ALREADY_SUBMITTED", "По этой форме уже приняты другие ответы");
    }

    /** Форма открыта другим респондентом: вход сменился между открытием и отправкой. */
    @ExceptionHandler(SecurityException.class)
    @ResponseStatus(HttpStatus.FORBIDDEN)
    ErrorResponse otherRespondent() {
        return new ErrorResponse("RESPONDENT_CHANGED", "Форма открыта под другим входом. Откройте опрос заново");
    }

    /** Вопросы изменились после открытия формы или номер прохождения не совпал с сохранённым. */
    @ExceptionHandler(IllegalStateException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    ErrorResponse formChanged() {
        return new ErrorResponse("FORM_CHANGED", "Опрос изменился. Откройте его заново");
    }

    @ExceptionHandler(IllegalArgumentException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    ErrorResponse invalidAnswers(IllegalArgumentException error) {
        return new ErrorResponse("VALIDATION_ERROR", error.getMessage());
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    ErrorResponse unreadable() {
        return new ErrorResponse("VALIDATION_ERROR", "Некорректный формат ответов");
    }
}
