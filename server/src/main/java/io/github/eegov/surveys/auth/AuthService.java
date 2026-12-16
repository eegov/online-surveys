package io.github.eegov.surveys.auth;

import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

/**
 * Регистрация пользователя. Логин приводится к нижнему регистру, пароль хранится только в виде хеша.
 */
@Service
public class AuthService {

    /** BCrypt учитывает только первые 72 байта пароля в UTF-8, остальные байты на хеш не влияют. */
    private static final int BCRYPT_MAX_BYTES = 72;

    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;

    public AuthService(UserRepository users, PasswordEncoder passwordEncoder) {
        this.users = users;
        this.passwordEncoder = passwordEncoder;
    }

    /**
     * Создаёт пользователя.
     *
     * @throws LoginTakenException если логин уже занят, в том числе в другом регистре
     * @throws DataIntegrityViolationException если при записи нарушено ограничение, но логин не занят
     */
    public void register(RegisterRequest request) {
        String login = normalizeLogin(request.login());
        if (users.findByLoginIgnoreCase(login).isPresent()) {
            throw new LoginTakenException();
        }
        try {
            users.saveAndFlush(new User(login, passwordEncoder.encode(request.password())));
        } catch (DataIntegrityViolationException e) {
            // Параллельная регистрация того же логина срабатывает на уникальном индексе по lower(login).
            // Если логин и после ошибки свободен, нарушено другое ограничение: это сбой, а не дубль.
            if (users.findByLoginIgnoreCase(login).isPresent()) {
                throw new LoginTakenException();
            }
            throw e;
        }
    }

    static boolean fitsBcrypt(String password) {
        return password.getBytes(StandardCharsets.UTF_8).length <= BCRYPT_MAX_BYTES;
    }

    /** Убираем по краям символы trim(), разделители и невидимые форматирующие символы Unicode. */
    static String normalizeLogin(String login) {
        int start = 0;
        int end = login.length();
        while (start < end && isLoginPadding(login.codePointAt(start))) {
            start += Character.charCount(login.codePointAt(start));
        }
        while (end > start && isLoginPadding(login.codePointBefore(end))) {
            end -= Character.charCount(login.codePointBefore(end));
        }
        return login.substring(start, end).toLowerCase(Locale.ROOT);
    }

    private static boolean isLoginPadding(int codePoint) {
        return codePoint <= ' ' || Character.isSpaceChar(codePoint)
                || Character.getType(codePoint) == Character.FORMAT;
    }
}
