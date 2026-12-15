package io.github.eegov.surveys.common;

import jakarta.servlet.RequestDispatcher;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.boot.webmvc.error.ErrorController;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Страница ошибки {@code /error} в формате {@link ErrorResponse} вместо стандартного ответа Spring Boot.
 * Сюда попадают ошибки вне контроллеров: например, запрос, который отклонил firewall Spring Security,
 * или исключение в фильтре. Статус исходной ошибки сохраняется.
 */
@RestController
public class ApiErrorController implements ErrorController {

    @RequestMapping("${server.error.path:/error}")
    public ResponseEntity<ErrorResponse> error(HttpServletRequest request) {
        // Без атрибута статуса это прямой запрос к /error, а не переход после ошибки.
        HttpStatusCode status = request.getAttribute(RequestDispatcher.ERROR_STATUS_CODE) instanceof Integer code
                ? HttpStatusCode.valueOf(code)
                : HttpStatus.NOT_FOUND;
        return ResponseEntity.status(status).body(ErrorResponse.forStatus(status));
    }
}
