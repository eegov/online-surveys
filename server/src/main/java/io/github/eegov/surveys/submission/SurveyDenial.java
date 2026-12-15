package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.common.ErrorResponse;
import java.util.Optional;
import org.springframework.http.HttpStatus;

/**
 * Причина, по которой сервер не выдаёт форму опроса (ЛР1, ONL-19). Коды и тексты совпадают с ключами и сообщениями
 * клиентского {@code SurveyAvailability}. Тело отказа содержит только код и сообщение, без данных опроса.
 */
enum SurveyDenial {
    /** Опрос не найден по публичной ссылке, черновик или ссылка некорректна. */
    UNPUBLISHED("unpublished", "Опрос ещё не опубликован", HttpStatus.NOT_FOUND),
    /** Приём ответов закрыт автором. */
    CLOSED("closed", "Приём ответов закрыт", HttpStatus.CONFLICT),
    /** Опрос только для вошедших, запрос от гостя. */
    LOGIN_REQUIRED("loginRequired", "Чтобы пройти опрос, войдите в аккаунт", HttpStatus.FORBIDDEN),
    /** Респондент исчерпал лимит прохождений. */
    LIMIT_REACHED("limitReached", "Лимит прохождений исчерпан", HttpStatus.CONFLICT);

    private final String code;
    private final String message;
    private final HttpStatus status;

    SurveyDenial(String code, String message, HttpStatus status) {
        this.code = code;
        this.message = message;
        this.status = status;
    }

    String code() {
        return code;
    }

    String message() {
        return message;
    }

    HttpStatus status() {
        return status;
    }

    ErrorResponse response() {
        return new ErrorResponse(code, message);
    }

    /**
     * Причина отказа для исключения из открытия или отправки формы. Сопоставление идёт по точному типу: другие
     * {@link SecurityException} и {@link IllegalStateException} (чужая попытка, изменённые вопросы) причинами
     * недоступности не считаются.
     */
    static Optional<SurveyDenial> of(Throwable error) {
        if (error instanceof SurveyUnavailableException unavailable) {
            return Optional.of(unavailable.denial());
        }
        Class<?> type = error.getClass();
        if (type == LoginRequiredException.class) {
            return Optional.of(LOGIN_REQUIRED);
        }
        if (type == AttemptLimitExceededException.class) {
            return Optional.of(LIMIT_REACHED);
        }
        return Optional.empty();
    }
}
