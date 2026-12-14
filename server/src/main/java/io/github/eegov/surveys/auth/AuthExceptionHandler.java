package io.github.eegov.surveys.auth;

import io.github.eegov.surveys.common.ErrorResponse;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.authentication.AuthenticationServiceException;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.validation.ObjectError;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Ошибки операций аутентификации в формате {@link ErrorResponse}. Действует только для {@link AuthController}:
 * единая обработка ошибок всего API относится к отдельной задаче.
 */
@RestControllerAdvice(assignableTypes = AuthController.class)
public class AuthExceptionHandler {

    private static final Logger LOG = LoggerFactory.getLogger(AuthExceptionHandler.class);

    @ExceptionHandler(MethodArgumentNotValidException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ErrorResponse invalidFields(MethodArgumentNotValidException e) {
        String message = e.getBindingResult().getAllErrors().stream()
                .map(ObjectError::getDefaultMessage)
                .distinct()
                .sorted()
                .collect(Collectors.joining("; "));
        return new ErrorResponse("VALIDATION_ERROR", message);
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ErrorResponse unreadableBody() {
        return new ErrorResponse("VALIDATION_ERROR", "Некорректный формат запроса");
    }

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
        return new ErrorResponse("INTERNAL_ERROR", "Внутренняя ошибка сервера. Повторите попытку позже");
    }

    @ExceptionHandler(EmailTakenException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public ErrorResponse emailTaken() {
        return new ErrorResponse("EMAIL_TAKEN", "Пользователь с таким email уже зарегистрирован");
    }
}
