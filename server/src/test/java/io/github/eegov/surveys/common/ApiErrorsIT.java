package io.github.eegov.surveys.common;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

/**
 * Единый формат ошибок API на настоящей обработке Spring: фильтры безопасности, исключения контроллеров,
 * стандартные ошибки Spring MVC и страница {@code /error}. Контроллер {@link FailingController} существует
 * только в контексте этого теста, в приложении таких адресов нет.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(ApiErrorsIT.FailingController.class)
class ApiErrorsIT {

    /** Внутренняя деталь сбоя, которая не должна попасть в ответ клиенту. */
    private static final String INTERNAL_DETAIL = "Connection to db-host:5432 refused";
    private static final String NOT_FOUND_MESSAGE = "Ресурс не найден";
    private static final String BAD_REQUEST_MESSAGE = "Некорректный формат запроса";
    private static final String INTERNAL_MESSAGE = "Внутренняя ошибка сервера. Повторите попытку позже";
    private static final int HTTP_UNSUPPORTED_MEDIA_TYPE = 415;

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void deleteUsers() {
        jdbcTemplate.update("delete from users");
    }

    @Test
    void unknownAddressRequiresLoginForGuestAndIsNotFoundAfterLogin() throws Exception {
        Browser guest = new Browser();
        assertError(guest.get("/api/nope"), HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "Требуется вход в систему");

        Browser user = loggedIn();
        assertError(user.get("/api/nope"), HttpStatus.NOT_FOUND, "NOT_FOUND", NOT_FOUND_MESSAGE);
    }

    @Test
    void responseStatusExceptionKeepsStatusWithoutReason() throws Exception {
        assertError(loggedIn().get("/api/test-errors/not-found"), HttpStatus.NOT_FOUND, "NOT_FOUND",
                NOT_FOUND_MESSAGE);
    }

    @Test
    void accessDeniedInControllerIsForbiddenBySecurity() throws Exception {
        assertError(loggedIn().get("/api/test-errors/access-denied"), HttpStatus.FORBIDDEN, "FORBIDDEN",
                "Недостаточно прав для этого действия");
    }

    @Test
    void unexpectedFailureIsServerErrorWithoutDetails() throws Exception {
        assertError(loggedIn().get("/api/test-errors/failure"), HttpStatus.INTERNAL_SERVER_ERROR,
                "INTERNAL_ERROR", INTERNAL_MESSAGE);
    }

    @Test
    void wrongParameterTypeIsValidationError() throws Exception {
        assertError(loggedIn().get("/api/test-errors/number?value=abc"), HttpStatus.BAD_REQUEST,
                "VALIDATION_ERROR", BAD_REQUEST_MESSAGE);
    }

    @Test
    void unsupportedMethodKeepsAllowHeader() throws Exception {
        Browser user = loggedIn();

        HttpResponse<String> response = user.send(HttpRequest.newBuilder(uri("/api/auth/me"))
                .header("X-XSRF-TOKEN", user.cookie("XSRF-TOKEN"))
                .DELETE());

        assertError(response, HttpStatus.METHOD_NOT_ALLOWED, "METHOD_NOT_ALLOWED",
                "Метод запроса не поддерживается");
        assertThat(response.headers().firstValue("Allow")).hasValue("GET");
    }

    @Test
    void unsupportedContentTypeKeepsStatusWithoutLogin() throws Exception {
        Browser guest = new Browser();
        guest.fetchCsrfToken();

        HttpResponse<String> response = guest.send(HttpRequest.newBuilder(uri("/api/auth/register"))
                .header("Content-Type", "text/plain")
                .header("X-XSRF-TOKEN", guest.cookie("XSRF-TOKEN"))
                .POST(HttpRequest.BodyPublishers.ofString("text")));

        assertError(response, HttpStatus.valueOf(HTTP_UNSUPPORTED_MEDIA_TYPE), "UNSUPPORTED_MEDIA_TYPE",
                "Неподдерживаемый формат данных");
    }

    /** Адрес с «;» отклоняет firewall Spring Security, ответ формирует страница ошибки {@code /error}. */
    @Test
    void rejectedRequestIsAnsweredByErrorPageInSameFormat() throws Exception {
        assertError(new Browser().get("/api/health;x"), HttpStatus.BAD_REQUEST, "VALIDATION_ERROR",
                BAD_REQUEST_MESSAGE);
    }

    private Browser loggedIn() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        String credentials = jsonMapper.writeValueAsString(
                Map.of("email", "user@example.com", "password", "secret-password"));
        assertThat(browser.post("/api/auth/register", credentials).statusCode()).isEqualTo(HttpStatus.CREATED.value());
        assertThat(browser.post("/api/auth/login", credentials).statusCode()).isEqualTo(HttpStatus.OK.value());
        return browser;
    }

    private void assertError(HttpResponse<String> response, HttpStatus status, String code, String message) {
        assertThat(response.statusCode()).isEqualTo(status.value());
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                type -> assertThat(type).startsWith("application/json"));
        assertThat(response.body()).doesNotContain(INTERNAL_DETAIL).doesNotContain("Exception");
        assertThat(jsonMapper.readValue(response.body(), ErrorResponse.class))
                .isEqualTo(new ErrorResponse(code, message));
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** Адреса, которые бросают исключения, как это может сделать будущая операция API. */
    @RestController
    @RequestMapping("/api/test-errors")
    static class FailingController {

        @GetMapping("/not-found")
        void notFound() {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, INTERNAL_DETAIL);
        }

        @GetMapping("/access-denied")
        void accessDenied() {
            throw new AccessDeniedException(INTERNAL_DETAIL);
        }

        @GetMapping("/failure")
        void failure() {
            throw new IllegalStateException(INTERNAL_DETAIL);
        }

        @GetMapping("/number")
        Long number(@RequestParam Long value) {
            return value;
        }
    }

    /** HTTP-клиент с хранилищем cookie, который отправляет CSRF-токен из cookie в заголовке, как клиент. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        void fetchCsrfToken() throws IOException, InterruptedException {
            assertThat(get("/api/auth/csrf").statusCode()).isEqualTo(HttpStatus.NO_CONTENT.value());
        }

        HttpResponse<String> get(String path) throws IOException, InterruptedException {
            return send(HttpRequest.newBuilder(uri(path)).GET());
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            return send(HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .header("X-XSRF-TOKEN", cookie("XSRF-TOKEN"))
                    .POST(HttpRequest.BodyPublishers.ofString(json)));
        }

        String cookie(String name) {
            return cookies.getCookieStore().get(uri("/")).stream()
                    .filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst().orElseThrow();
        }

        HttpResponse<String> send(HttpRequest.Builder request) throws IOException, InterruptedException {
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }
}
