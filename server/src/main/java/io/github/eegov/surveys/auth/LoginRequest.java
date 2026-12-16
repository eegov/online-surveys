package io.github.eegov.surveys.auth;

import jakarta.validation.constraints.NotBlank;

/**
 * Данные входа.
 *
 * @param email    логин в любом регистре
 * @param password пароль
 */
public record LoginRequest(
        @LoginName String email,

        @NotBlank(message = "Укажите пароль")
        String password) {

    public LoginRequest {
        email = email == null ? null : AuthService.normalizeEmail(email);
    }
}
