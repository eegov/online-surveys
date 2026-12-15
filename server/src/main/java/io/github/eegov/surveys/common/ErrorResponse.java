package io.github.eegov.surveys.common;

/**
 * Тело ответа об ошибке.
 *
 * @param code    машиночитаемый код ошибки, например {@code EMAIL_TAKEN}
 * @param message сообщение для пользователя на русском без внутренних деталей системы
 */
public record ErrorResponse(String code, String message) {
}
