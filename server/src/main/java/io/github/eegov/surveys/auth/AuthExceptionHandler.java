package io.github.eegov.surveys.auth;

import io.github.eegov.surveys.common.ErrorResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.AuthenticationServiceException;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Ошибки, которые есть только у операций аутентификации, в формате {@link ErrorResponse}. Действует только для
 * {@link AuthController} и проверяется раньше общего {@code ApiExceptionHandler}: иначе его обработчик любого
 * исключения перехватил бы и эти. Ошибки валидации и непредвиденные сбои обрабатывает общий обработчик.
 */
@RestControllerAdvice(assignableTypes = AuthController.class)
@Order(Ordered.HIGHEST_PRECEDENCE)
public class AuthExceptionHandler {

    private static final Logger LOG = LoggerFactory.getLogger(AuthExceptionHandler.class);

    @ExceptionHandler(BadCredentialsException.class)
    @ResponseStatus(HttpStatus.UNAUTHORIZED)
    public ErrorResponse badCredentials() {
        // Одно сообщение для неизвестного email и неверного пароля: по ответу нельзя узнать, есть ли такой адрес.
        return new ErrorResponse("BAD_CREDENTIALS", "Неверный email или пароль");
    }

    /**
     * Сбой при проверке пароля, например недоступна база данных. Spring Security оборачивает его
     * в {@link AuthenticationServiceException}; без этого обработчика он дошёл бы до фильтров
     * и превратился в ответ 401 «Требуется вход».
     */
    @ExceptionHandler(AuthenticationServiceException.class)
    @ResponseStatus(HttpStatus.INTERNAL_SERVER_ERROR)
    public ErrorResponse authenticationServiceFailure(AuthenticationServiceException e) {
        LOG.error("Login failed because of an internal error", e);
        return ErrorResponse.INTERNAL_ERROR;
    }

    @ExceptionHandler(EmailTakenException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public ErrorResponse emailTaken() {
        return new ErrorResponse("EMAIL_TAKEN", "Пользователь с таким email уже зарегистрирован");
    }
}
