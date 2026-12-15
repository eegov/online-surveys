package io.github.eegov.surveys.auth;

import jakarta.validation.constraints.NotBlank;

/**
 * Данные входа.
 *
 * @param email    адрес в любом регистре
 * @param password пароль
 */
public record LoginRequest(
        @NotBlank(message = "Укажите email")
        String email,

        @NotBlank(message = "Укажите пароль")
        String password) {
}
