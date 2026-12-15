package io.github.eegov.surveys.common;

import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;

/**
 * Тело ответа об ошибке.
 *
 * @param code    машиночитаемый код ошибки, например {@code EMAIL_TAKEN}
 * @param message сообщение для пользователя на русском без внутренних деталей системы
 */
public record ErrorResponse(String code, String message) {

    /** Непредвиденный сбой сервера: причина остаётся только в журнале сервера. */
    public static final ErrorResponse INTERNAL_ERROR =
            new ErrorResponse("INTERNAL_ERROR", "Внутренняя ошибка сервера. Повторите попытку позже");

    private static final ErrorResponse BAD_REQUEST =
            new ErrorResponse("VALIDATION_ERROR", "Некорректный формат запроса");
    private static final ErrorResponse UNAUTHORIZED =
            new ErrorResponse("UNAUTHORIZED", "Требуется вход в систему");
    private static final ErrorResponse FORBIDDEN =
            new ErrorResponse("FORBIDDEN", "Недостаточно прав для этого действия");
    private static final ErrorResponse NOT_FOUND = new ErrorResponse("NOT_FOUND", "Ресурс не найден");
    private static final ErrorResponse METHOD_NOT_ALLOWED =
            new ErrorResponse("METHOD_NOT_ALLOWED", "Метод запроса не поддерживается");
    private static final ErrorResponse UNSUPPORTED_MEDIA_TYPE =
            new ErrorResponse("UNSUPPORTED_MEDIA_TYPE", "Неподдерживаемый формат данных");
    private static final ErrorResponse REQUEST_ERROR =
            new ErrorResponse("REQUEST_ERROR", "Запрос не может быть выполнен");

    /**
     * Общий ответ для статуса, когда у ошибки нет своего кода: ошибки Spring MVC, исключения с заданным статусом
     * и страница {@code /error}. Тексты для 400, 401, 403 и 404 совпадают с теми, что показывает клиент.
     */
    public static ErrorResponse forStatus(HttpStatusCode status) {
        if (status.is5xxServerError()) {
            return INTERNAL_ERROR;
        }
        HttpStatus known = HttpStatus.resolve(status.value());
        if (known == null) {
            return REQUEST_ERROR;
        }
        return switch (known) {
            case BAD_REQUEST -> BAD_REQUEST;
            case UNAUTHORIZED -> UNAUTHORIZED;
            case FORBIDDEN -> FORBIDDEN;
            case NOT_FOUND -> NOT_FOUND;
            case METHOD_NOT_ALLOWED -> METHOD_NOT_ALLOWED;
            case UNSUPPORTED_MEDIA_TYPE -> UNSUPPORTED_MEDIA_TYPE;
            default -> REQUEST_ERROR;
        };
    }
}
