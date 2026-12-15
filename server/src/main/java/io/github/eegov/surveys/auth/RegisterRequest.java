package io.github.eegov.surveys.auth;

import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * Данные регистрации.
 *
 * @param email    адрес, уникальный без учёта регистра
 * @param password пароль от 8 до 72 символов
 */
public record RegisterRequest(
        @NotBlank(message = "Укажите email")
        @Email(message = "Некорректный email")
        @Size(max = RegisterRequest.EMAIL_MAX_LENGTH, message = "Email должен быть не длиннее 255 символов")
        String email,

        @NotBlank(message = "Укажите пароль")
        @Size(min = RegisterRequest.PASSWORD_MIN_LENGTH, max = RegisterRequest.PASSWORD_MAX_LENGTH,
                message = "Пароль должен содержать от 8 до 72 символов")
        String password) {

    /** Длина столбца users.email. */
    static final int EMAIL_MAX_LENGTH = 255;
    static final int PASSWORD_MIN_LENGTH = 8;
    static final int PASSWORD_MAX_LENGTH = 72;

    /** Пробелы по краям email отбрасываются, как при входе. */
    public RegisterRequest {
        email = email == null ? null : email.trim();
    }

    /**
     * BCrypt отказывается хешировать пароль длиннее 72 байт в UTF-8. Кириллица занимает в UTF-8 два байта,
     * поэтому 72 символа ещё не гарантируют 72 байта.
     */
    @AssertTrue(message = "Пароль слишком длинный: используйте до 36 символов кириллицы или до 72 латинских")
    public boolean isPasswordWithinBcryptLimit() {
        return password == null || AuthService.fitsBcrypt(password);
    }
}
