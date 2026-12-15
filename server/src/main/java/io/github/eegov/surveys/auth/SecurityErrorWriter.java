package io.github.eegov.surveys.auth;

import io.github.eegov.surveys.common.ErrorResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.security.web.access.AccessDeniedHandler;
import org.springframework.security.web.csrf.CsrfException;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Ответы фильтров Spring Security в формате {@link ErrorResponse}: 401 без входа и 403 при отказе,
 * в том числе при отсутствующем или неверном CSRF-токене.
 */
@Component
public class SecurityErrorWriter implements AuthenticationEntryPoint, AccessDeniedHandler {

    private final JsonMapper jsonMapper;

    public SecurityErrorWriter(JsonMapper jsonMapper) {
        this.jsonMapper = jsonMapper;
    }

    @Override
    public void commence(HttpServletRequest request, HttpServletResponse response,
            AuthenticationException authException) throws IOException {
        write(response, HttpStatus.UNAUTHORIZED, new ErrorResponse("UNAUTHORIZED", "Требуется вход в систему"));
    }

    @Override
    public void handle(HttpServletRequest request, HttpServletResponse response,
            AccessDeniedException accessDeniedException) throws IOException {
        ErrorResponse error = accessDeniedException instanceof CsrfException
                ? new ErrorResponse("CSRF_INVALID", "Сессия устарела. Обновите страницу и повторите действие")
                : new ErrorResponse("FORBIDDEN", "Недостаточно прав для этого действия");
        write(response, HttpStatus.FORBIDDEN, error);
    }

    private void write(HttpServletResponse response, HttpStatus status, ErrorResponse error) throws IOException {
        response.setStatus(status.value());
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        jsonMapper.writeValue(response.getOutputStream(), error);
    }
}
