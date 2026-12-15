package io.github.eegov.surveys.auth;

/**
 * Вошедший пользователь в ответах сервера.
 *
 * @param id    идентификатор пользователя
 * @param email адрес в нижнем регистре
 */
public record UserResponse(Long id, String email) {

    static UserResponse of(AuthUser user) {
        return new UserResponse(user.getId(), user.getEmail());
    }
}
