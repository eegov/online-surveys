package io.github.eegov.surveys.auth;

import static java.net.HttpURLConnection.HTTP_CONFLICT;
import static java.net.HttpURLConnection.HTTP_INTERNAL_ERROR;
import static java.net.HttpURLConnection.HTTP_NO_CONTENT;
import static java.net.HttpURLConnection.HTTP_UNAUTHORIZED;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import io.github.eegov.surveys.common.ErrorResponse;
import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
import java.io.IOException;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.CannotCreateTransactionException;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

/**
 * Сбой базы данных при входе и регистрации. Запрос проходит настоящую цепочку фильтров с корректным CSRF-токеном,
 * а отказ базы моделируется заменой хранилища пользователей только в этом контексте.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class AuthDatabaseFailureIT {

    /** Текст причины, который не должен попасть в ответ клиенту. */
    private static final String INTERNAL_DETAIL = "Connection to db-host:5432 refused";
    private static final String EMAIL = "user@example.com";
    private static final ErrorResponse INTERNAL_ERROR =
            new ErrorResponse("INTERNAL_ERROR", "Внутренняя ошибка сервера. Повторите попытку позже");

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @MockitoBean
    private UserRepository users;

    private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
    private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

    @Test
    void databaseFailureDuringLoginIsServerErrorWithoutDetails() throws Exception {
        when(users.findByEmailIgnoreCase(anyString()))
                .thenThrow(new DataAccessResourceFailureException(INTERNAL_DETAIL));

        assertInternalError(login());
    }

    @Test
    void databaseFailureDuringRegistrationLookupIsServerErrorWithoutDetails() throws Exception {
        when(users.findByEmailIgnoreCase(anyString()))
                .thenThrow(new DataAccessResourceFailureException(INTERNAL_DETAIL));

        assertInternalError(register());
    }

    @Test
    void unavailableTransactionDuringRegistrationIsServerErrorWithoutDetails() throws Exception {
        // Так отвечает JpaTransactionManager, когда не может получить соединение с базой.
        when(users.findByEmailIgnoreCase(anyString())).thenReturn(Optional.empty());
        when(users.saveAndFlush(any())).thenThrow(new CannotCreateTransactionException(INTERNAL_DETAIL));

        assertInternalError(register());
    }

    @Test
    void integrityViolationForTakenEmailIsConflict() throws Exception {
        // Параллельная регистрация: при проверке адрес свободен, при записи его уже занял другой запрос.
        when(users.findByEmailIgnoreCase(anyString()))
                .thenReturn(Optional.empty(), Optional.of(new User(EMAIL, "{bcrypt}hash")));
        when(users.saveAndFlush(any())).thenThrow(new DataIntegrityViolationException(INTERNAL_DETAIL));

        HttpResponse<String> response = register();

        assertThat(response.statusCode()).isEqualTo(HTTP_CONFLICT);
        assertThat(jsonMapper.readValue(response.body(), ErrorResponse.class))
                .isEqualTo(new ErrorResponse("EMAIL_TAKEN", "Пользователь с таким email уже зарегистрирован"));
    }

    @Test
    void integrityViolationWithFreeEmailIsServerErrorWithoutDetails() throws Exception {
        // Нарушение другого ограничения: адрес по-прежнему свободен, это не дубль.
        when(users.findByEmailIgnoreCase(anyString())).thenReturn(Optional.empty());
        when(users.saveAndFlush(any())).thenThrow(new DataIntegrityViolationException(INTERNAL_DETAIL));

        assertInternalError(register());
    }

    @Test
    void unknownUserIsStillUnauthorized() throws Exception {
        when(users.findByEmailIgnoreCase(anyString())).thenReturn(Optional.empty());

        HttpResponse<String> response = login();

        assertThat(response.statusCode()).isEqualTo(HTTP_UNAUTHORIZED);
        assertThat(jsonMapper.readValue(response.body(), ErrorResponse.class))
                .isEqualTo(new ErrorResponse("BAD_CREDENTIALS", "Неверный email или пароль"));
    }

    private void assertInternalError(HttpResponse<String> response) {
        assertThat(response.statusCode()).isEqualTo(HTTP_INTERNAL_ERROR);
        assertThat(response.body()).doesNotContain(INTERNAL_DETAIL).doesNotContain("Exception");
        assertThat(jsonMapper.readValue(response.body(), ErrorResponse.class)).isEqualTo(INTERNAL_ERROR);
    }

    private HttpResponse<String> login() throws IOException, InterruptedException {
        return post("/api/auth/login");
    }

    private HttpResponse<String> register() throws IOException, InterruptedException {
        return post("/api/auth/register");
    }

    private HttpResponse<String> post(String path) throws IOException, InterruptedException {
        HttpResponse<String> csrf = client.send(HttpRequest.newBuilder(uri("/api/auth/csrf")).GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(csrf.statusCode()).isEqualTo(HTTP_NO_CONTENT);
        String token = cookies.getCookieStore().get(uri("/")).stream()
                .filter(cookie -> cookie.getName().equals("XSRF-TOKEN"))
                .map(HttpCookie::getValue).findFirst().orElseThrow();

        String body = jsonMapper.writeValueAsString(Map.of("email", EMAIL, "password", "password1"));
        HttpRequest request = HttpRequest.newBuilder(uri(path))
                .header("Content-Type", "application/json")
                .header("X-XSRF-TOKEN", token)
                .POST(HttpRequest.BodyPublishers.ofString(body))
                .build();
        return client.send(request, HttpResponse.BodyHandlers.ofString());
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }
}
