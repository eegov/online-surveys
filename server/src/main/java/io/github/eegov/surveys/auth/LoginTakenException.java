package io.github.eegov.surveys.auth;

/**
 * Логин уже занят другим пользователем (без учёта регистра).
 */
public class LoginTakenException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public LoginTakenException() {
        super("Login is already registered");
    }
}
