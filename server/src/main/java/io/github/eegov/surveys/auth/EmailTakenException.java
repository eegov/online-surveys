package io.github.eegov.surveys.auth;

/**
 * Email уже занят другим пользователем (без учёта регистра).
 */
public class EmailTakenException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public EmailTakenException() {
        super("Email is already registered");
    }
}
