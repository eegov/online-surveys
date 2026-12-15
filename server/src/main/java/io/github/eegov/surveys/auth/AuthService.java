package io.github.eegov.surveys.auth;

import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

/**
 * Регистрация пользователя: email приводится к нижнему регистру, пароль хранится только в виде хеша.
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
     * @throws EmailTakenException если email уже занят, в том числе в другом регистре
     * @throws DataIntegrityViolationException если при записи нарушено ограничение, но адрес не занят
     */
    public void register(RegisterRequest request) {
        String email = normalizeEmail(request.email());
        if (users.findByEmailIgnoreCase(email).isPresent()) {
            throw new EmailTakenException();
        }
        try {
            users.saveAndFlush(new User(email, passwordEncoder.encode(request.password())));
        } catch (DataIntegrityViolationException e) {
            // Параллельная регистрация того же адреса срабатывает на уникальном индексе по lower(email).
            // Если адрес и после ошибки свободен, нарушено другое ограничение: это сбой, а не дубль.
            if (users.findByEmailIgnoreCase(email).isPresent()) {
                throw new EmailTakenException();
            }
            throw e;
        }
    }

    static boolean fitsBcrypt(String password) {
        return password.getBytes(StandardCharsets.UTF_8).length <= BCRYPT_MAX_BYTES;
    }

    static String normalizeEmail(String email) {
        return email.trim().toLowerCase(Locale.ROOT);
    }
}
