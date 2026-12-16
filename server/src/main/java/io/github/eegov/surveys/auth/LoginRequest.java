package io.github.eegov.surveys.auth;

import jakarta.validation.constraints.NotBlank;

/**
 * Данные входа.
 *
 * @param login    логин в любом регистре
 * @param password пароль
 */
public record LoginRequest(
        @LoginName String login,

        @NotBlank(message = "Укажите пароль")
        String password) {

    public LoginRequest {
        login = login == null ? null : AuthService.normalizeLogin(login);
    }
}
