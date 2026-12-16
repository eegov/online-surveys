package io.github.eegov.surveys.auth;

/**
 * Вошедший пользователь в ответах сервера.
 *
 * @param id    идентификатор пользователя
 * @param login логин в нижнем регистре
 */
public record UserResponse(Long id, String login) {

    static UserResponse of(AuthUser user) {
        return new UserResponse(user.getId(), user.getLogin());
    }
}
