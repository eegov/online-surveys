package io.github.eegov.surveys.common;

import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.AuthenticationException;
import org.springframework.validation.ObjectError;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.WebRequest;
import org.springframework.web.servlet.mvc.method.annotation.ResponseEntityExceptionHandler;

/**
 * Ошибки всех контроллеров API в формате {@link ErrorResponse}. Стандартные ошибки Spring MVC сохраняют свой
 * статус и заголовки (например, Allow для 405), меняется только тело. Непредвиденное исключение превращается
 * в 500 без подробностей, причина пишется в журнал.
 *
 * <p>Обработчики отдельных контроллеров, например {@code AuthExceptionHandler}, проверяются раньше этого:
 * у него наименьший приоритет.
 */
@RestControllerAdvice
@Order(Ordered.LOWEST_PRECEDENCE)
public class ApiExceptionHandler extends ResponseEntityExceptionHandler {

    private static final Logger LOG = LoggerFactory.getLogger(ApiExceptionHandler.class);

    /**
     * Ответы 401 и 403 формируют фильтры Spring Security: они отличают гостя от вошедшего пользователя.
     * Исключение пробрасывается дальше тем же объектом, и Spring MVC передаёт его фильтрам.
     */
    @ExceptionHandler({AccessDeniedException.class, AuthenticationException.class})
    public void rethrowSecurityException(RuntimeException e) {
        throw e;
    }

    /** Исключение без своего обработчика: статус из {@link ResponseStatus}, если он задан, иначе 500. */
    @ExceptionHandler(Exception.class)
    public ResponseEntity<Object> unexpected(Exception e, WebRequest request) {
        ResponseStatus annotation = AnnotatedElementUtils.findMergedAnnotation(e.getClass(), ResponseStatus.class);
        HttpStatusCode status = annotation == null ? HttpStatus.INTERNAL_SERVER_ERROR : annotation.code();
        return handleExceptionInternal(e, null, new HttpHeaders(), status, request);
    }

    @Override
    protected ResponseEntity<Object> handleMethodArgumentNotValid(MethodArgumentNotValidException e,
            HttpHeaders headers, HttpStatusCode status, WebRequest request) {
        String message = e.getBindingResult().getAllErrors().stream()
                .map(ObjectError::getDefaultMessage)
                .distinct()
                .sorted()
                .collect(Collectors.joining("; "));
        return handleExceptionInternal(e, new ErrorResponse("VALIDATION_ERROR", message), headers, status, request);
    }

    /** Общая точка всех ответов этого обработчика: тело без своего кода заменяется ответом по статусу. */
    @Override
    protected ResponseEntity<Object> handleExceptionInternal(Exception e, Object body, HttpHeaders headers,
            HttpStatusCode status, WebRequest request) {
        if (status.is5xxServerError()) {
            LOG.error("Request failed with status {}", status.value(), e);
        }
        Object error = body instanceof ErrorResponse ? body : ErrorResponse.forStatus(status);
        return super.handleExceptionInternal(e, error, headers, status, request);
    }
}
