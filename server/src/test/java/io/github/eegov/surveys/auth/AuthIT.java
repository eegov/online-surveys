package io.github.eegov.surveys.auth;

import static java.net.HttpURLConnection.HTTP_BAD_REQUEST;
import static java.net.HttpURLConnection.HTTP_CONFLICT;
import static java.net.HttpURLConnection.HTTP_CREATED;
import static java.net.HttpURLConnection.HTTP_FORBIDDEN;
import static java.net.HttpURLConnection.HTTP_NO_CONTENT;
import static java.net.HttpURLConnection.HTTP_OK;
import static java.net.HttpURLConnection.HTTP_UNAUTHORIZED;
import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.common.ErrorResponse;
import java.io.IOException;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.json.JsonMapper;

/**
 * Интеграционный тест аутентификации: настоящий PostgreSQL в Docker, сервер на случайном порту
 * и HTTP-клиент, который хранит cookie и передаёт CSRF-токен так же, как браузер с клиентом.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class AuthIT {

    private static final String LOGIN = "user@example.com";
    private static final String PASSWORD = "secret-password";
    private static final String CSRF_MESSAGE = "Сессия устарела. Обновите страницу и повторите действие";
    /** Укладывается в 72 символа, но в UTF-8 занимает 80 байт. */
    private static final int CYRILLIC_LETTERS = 40;
    /** Предел BCrypt: байты пароля после 72-го на хеш не влияют. */
    private static final int BCRYPT_MAX_BYTES = 72;
    private static final int HTTP_UNSUPPORTED_MEDIA_TYPE = 415;

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private JsonMapper jsonMapper;

    @BeforeEach
    void deleteUsers() {
        jdbcTemplate.update("delete from users");
    }

    @Test
    void csrfEndpointSetsTokenCookieReadableByScript() throws Exception {
        Browser browser = new Browser();

        HttpResponse<String> response = browser.get("/api/auth/csrf");

        assertThat(response.statusCode()).isEqualTo(HTTP_NO_CONTENT);
        String setCookie = response.headers().allValues("Set-Cookie").stream()
                .filter(header -> header.startsWith("XSRF-TOKEN=")).findFirst().orElseThrow();
        assertThat(setCookie).doesNotContainIgnoringCase("HttpOnly");
        assertThat(browser.cookie("XSRF-TOKEN")).isNotBlank();
    }

    @Test
    void registrationStoresOnlyPasswordHashAndDoesNotLogIn() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();

        HttpResponse<String> response = browser.post("/api/auth/register",
                credentials(" User@Example.com ", PASSWORD));

        assertThat(response.statusCode()).isEqualTo(HTTP_CREATED);
        assertThat(response.body()).isEmpty();
        Map<String, Object> row = jdbcTemplate.queryForMap("select login, password_hash from users");
        String hash = (String) row.get("password_hash");
        assertThat(row.get("login")).isEqualTo(LOGIN);
        assertThat(hash).startsWith("{bcrypt}$2").doesNotContain(PASSWORD);
        assertThat(passwordEncoder.matches(PASSWORD, hash)).isTrue();
        assertThat(browser.get("/api/auth/me").statusCode()).isEqualTo(HTTP_UNAUTHORIZED);
    }

    @Test
    void loginWithoutAtSignWorksAndIsUniqueIgnoringCase() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        String login = "Участник-51";
        assertThat(browser.post("/api/auth/register", credentials(" " + login + " ", PASSWORD)).statusCode())
                .isEqualTo(HTTP_CREATED);
        assertThat(browser.post("/api/auth/register", credentials("участник-51", PASSWORD)).statusCode())
                .isEqualTo(HTTP_CONFLICT);
        assertThat(browser.post("/api/auth/login", credentials("УЧАСТНИК-51", PASSWORD)).statusCode())
                .isEqualTo(HTTP_OK);
        assertThat(read(browser.get("/api/auth/me"), UserResponse.class).login()).isEqualTo("участник-51");
        assertThat(jdbcTemplate.queryForObject("select count(*) from users", Integer.class)).isOne();
    }

    @Test
    void invisibleLoginCharactersCannotCreateBlankOrDuplicateAccounts() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        for (String endpoint : List.of("/api/auth/register", "/api/auth/login")) {
            for (String blank : List.of("\u00a0\u00a0", "\u2007", "\u3000", "\u200b", " \u00a0\u200b ")) {
                assertError(browser.post(endpoint, credentials(blank, PASSWORD)),
                        HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите логин");
            }
            assertError(browser.post(endpoint, credentials("Ав\u200bтор", PASSWORD)),
                    HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Уберите управляющие символы из логина");
        }

        assertThat(browser.post("/api/auth/register", credentials("Автор-7", PASSWORD)).statusCode())
                .isEqualTo(HTTP_CREATED);
        assertError(browser.post("/api/auth/register", credentials("АВТОР-7\u00a0", PASSWORD)),
                HTTP_CONFLICT, "LOGIN_TAKEN", "Этот логин уже занят");
        assertThat(browser.post("/api/auth/login", credentials("\u200bАвтор-7\u2007", PASSWORD)).statusCode())
                .isEqualTo(HTTP_OK);
        assertThat(read(browser.get("/api/auth/me"), UserResponse.class).login()).isEqualTo("автор-7");
        assertThat(jdbcTemplate.queryForObject("select count(*) from users", Integer.class)).isOne();
    }

    @Test
    void sameLoginInAnotherCaseCannotRegisterTwice() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        browser.post("/api/auth/register", credentials(LOGIN, PASSWORD));

        HttpResponse<String> response = browser.post("/api/auth/register",
                credentials("USER@example.COM", "another-password"));

        assertError(response, HTTP_CONFLICT, "LOGIN_TAKEN", "Этот логин уже занят");
        assertThat(jdbcTemplate.queryForObject("select count(*) from users", Integer.class)).isEqualTo(1);
    }

    @Test
    void loginInAnyCaseKeepsUserInSessionBetweenRequests() throws Exception {
        Long id = registerUser();
        Browser browser = new Browser();
        browser.fetchCsrfToken();

        HttpResponse<String> login = browser.post("/api/auth/login", credentials(" User@EXAMPLE.com ", PASSWORD));

        assertThat(login.statusCode()).isEqualTo(HTTP_OK);
        assertThat(read(login, UserResponse.class)).isEqualTo(new UserResponse(id, LOGIN));
        for (int i = 0; i < 2; i++) {
            HttpResponse<String> me = browser.get("/api/auth/me");
            assertThat(me.statusCode()).isEqualTo(HTTP_OK);
            assertThat(read(me, UserResponse.class)).isEqualTo(new UserResponse(id, LOGIN));
        }
    }

    @Test
    void wrongPasswordAndUnknownLoginAreRejectedTheSameWay() throws Exception {
        registerUser();
        Browser browser = new Browser();
        browser.fetchCsrfToken();

        HttpResponse<String> wrongPassword = browser.post("/api/auth/login", credentials(LOGIN, "wrong-password"));
        HttpResponse<String> unknownLogin = browser.post("/api/auth/login",
                credentials("nobody@example.com", PASSWORD));

        assertError(wrongPassword, HTTP_UNAUTHORIZED, "BAD_CREDENTIALS", "Неверный логин или пароль");
        assertError(unknownLogin, HTTP_UNAUTHORIZED, "BAD_CREDENTIALS", "Неверный логин или пароль");
        assertThat(browser.get("/api/auth/me").statusCode()).isEqualTo(HTTP_UNAUTHORIZED);
    }

    @Test
    void passwordLongerThanBcryptLimitDoesNotMatchItsFirst72Bytes() throws Exception {
        String password = "a".repeat(BCRYPT_MAX_BYTES);
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        assertThat(browser.post("/api/auth/register", credentials(LOGIN, password)).statusCode())
                .isEqualTo(HTTP_CREATED);

        HttpResponse<String> longer = browser.post("/api/auth/login", credentials(LOGIN, password + "wrong"));

        assertError(longer, HTTP_UNAUTHORIZED, "BAD_CREDENTIALS", "Неверный логин или пароль");
        assertThat(browser.get("/api/auth/me").statusCode()).isEqualTo(HTTP_UNAUTHORIZED);
        assertThat(browser.post("/api/auth/login", credentials(LOGIN, password)).statusCode()).isEqualTo(HTTP_OK);
    }

    @Test
    void loginReplacesSessionIdAndCsrfToken() throws Exception {
        registerUser();
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        String tokenBeforeLogin = browser.cookie("XSRF-TOKEN");

        HttpResponse<String> login = browser.post("/api/auth/login", credentials(LOGIN, PASSWORD));
        String firstSession = browser.cookie("JSESSIONID");
        String tokenAfterLogin = browser.cookie("XSRF-TOKEN");

        assertThat(firstSession).isNotBlank();
        assertThat(tokenAfterLogin).isNotBlank().isNotEqualTo(tokenBeforeLogin);
        // Новый токен приходит одной записью cookie, без промежуточного удаления старого.
        assertThat(login.headers().allValues("Set-Cookie")).filteredOn(header -> header.startsWith("XSRF-TOKEN="))
                .hasSize(1);
        HttpResponse<String> staleToken = browser.postWithToken("/api/auth/logout", "", tokenBeforeLogin);
        assertError(staleToken, HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertThat(browser.get("/api/auth/me").statusCode()).isEqualTo(HTTP_OK);

        assertThat(browser.post("/api/auth/login", credentials(LOGIN, PASSWORD)).statusCode()).isEqualTo(HTTP_OK);
        assertThat(browser.cookie("JSESSIONID")).isNotBlank().isNotEqualTo(firstSession);
    }

    @Test
    void logoutEndsSessionOnServer() throws Exception {
        registerUser();
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        browser.post("/api/auth/login", credentials(LOGIN, PASSWORD));
        String session = browser.cookie("JSESSIONID");
        assertThat(getMeWithSessionCookie(session).statusCode()).isEqualTo(HTTP_OK);

        HttpResponse<String> logout = browser.post("/api/auth/logout", "");

        assertThat(logout.statusCode()).isEqualTo(HTTP_NO_CONTENT);
        assertThat(browser.cookie("XSRF-TOKEN")).isNull();
        assertError(browser.get("/api/auth/me"), HTTP_UNAUTHORIZED, "UNAUTHORIZED", "Требуется вход в систему");
        // Старый идентификатор сессии, отправленный вручную, тоже не действует: сессия уничтожена на сервере.
        assertThat(getMeWithSessionCookie(session).statusCode()).isEqualTo(HTTP_UNAUTHORIZED);
    }

    @Test
    void mutatingRequestWithoutValidCsrfTokenIsForbidden() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();

        HttpResponse<String> withoutToken = browser.postWithToken("/api/auth/register",
                credentials(LOGIN, PASSWORD), null);
        HttpResponse<String> wrongToken = browser.postWithToken("/api/auth/register",
                credentials(LOGIN, PASSWORD), "forged-token");

        assertError(withoutToken, HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertError(wrongToken, HTTP_FORBIDDEN, "CSRF_INVALID", CSRF_MESSAGE);
        assertThat(jdbcTemplate.queryForObject("select count(*) from users", Integer.class)).isZero();
    }

    @Test
    void loginLimitsMatchForRegistrationAndSignIn() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        String max = "a".repeat(LoginName.MAX_LENGTH);
        for (String endpoint : List.of("/api/auth/register", "/api/auth/login")) {
            for (String blank : List.of("", "   ")) {
                assertError(browser.post(endpoint, credentials(blank, PASSWORD)),
                        HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите логин");
            }
            assertError(browser.post(endpoint, credentials(max + "a", PASSWORD)),
                    HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Логин должен быть не длиннее 255 символов");
            assertError(browser.post(endpoint, credentials("a\nb", PASSWORD)),
                    HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Уберите управляющие символы из логина");
        }
        assertThat(browser.post("/api/auth/register", credentials(" " + max + " ", PASSWORD)).statusCode())
                .isEqualTo(HTTP_CREATED);
        assertThat(browser.post("/api/auth/login", credentials(max, PASSWORD)).statusCode()).isEqualTo(HTTP_OK);
        assertThat(read(browser.get("/api/auth/me"), UserResponse.class).login()).isEqualTo(max);
    }

    @Test
    void invalidRegistrationDataIsRejected() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();

        assertError(browser.post("/api/auth/register", credentials(LOGIN, "short")),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Пароль должен содержать от 8 до 72 символов");
        // 40 символов кириллицы проходят ограничение по символам, но занимают 80 байт, больше предела BCrypt.
        assertError(browser.post("/api/auth/register", credentials(LOGIN, "ж".repeat(CYRILLIC_LETTERS))),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR",
                "Пароль слишком длинный: используйте до 36 символов кириллицы или до 72 латинских");
        assertError(browser.post("/api/auth/register", "{\"login\":"),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Некорректный формат запроса");
        assertError(browser.post("/api/auth/login", credentials(" ", "")),
                HTTP_BAD_REQUEST, "VALIDATION_ERROR", "Укажите логин; Укажите пароль");
        assertThat(jdbcTemplate.queryForObject("select count(*) from users", Integer.class)).isZero();
    }

    @Test
    void healthIsOpenAndOtherAddressesRequireLogin() throws Exception {
        Browser browser = new Browser();

        assertThat(browser.get("/api/health").statusCode()).isEqualTo(HTTP_OK);
        assertError(browser.get("/api/surveys"), HTTP_UNAUTHORIZED, "UNAUTHORIZED", "Требуется вход в систему");
    }

    @Test
    void errorPageKeepsOriginalStatusWithoutLogin() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();

        HttpResponse<String> response = browser.send(HttpRequest.newBuilder(uri("/api/auth/register"))
                .header("Content-Type", "text/plain")
                .header("X-XSRF-TOKEN", browser.cookie("XSRF-TOKEN"))
                .POST(HttpRequest.BodyPublishers.ofString("text")));

        assertThat(response.statusCode()).isEqualTo(HTTP_UNSUPPORTED_MEDIA_TYPE);
    }

    private Long registerUser() throws Exception {
        Browser browser = new Browser();
        browser.fetchCsrfToken();
        HttpResponse<String> response = browser.post("/api/auth/register", credentials(LOGIN, PASSWORD));
        assertThat(response.statusCode()).isEqualTo(HTTP_CREATED);
        return jdbcTemplate.queryForObject("select id from users", Long.class);
    }

    private HttpResponse<String> getMeWithSessionCookie(String sessionId) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(uri("/api/auth/me"))
                .header("Cookie", "JSESSIONID=" + sessionId)
                .GET().build();
        return HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
    }

    private void assertError(HttpResponse<String> response, int status, String code, String message) {
        assertThat(response.statusCode()).isEqualTo(status);
        assertThat(response.headers().firstValue("Content-Type")).hasValueSatisfying(
                type -> assertThat(type).startsWith("application/json"));
        assertThat(read(response, ErrorResponse.class)).isEqualTo(new ErrorResponse(code, message));
    }

    private <T> T read(HttpResponse<String> response, Class<T> type) {
        return jsonMapper.readValue(response.body(), type);
    }

    private String credentials(String login, String password) {
        return jsonMapper.writeValueAsString(Map.of("login", login, "password", password));
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    /** HTTP-клиент с хранилищем cookie, который отправляет CSRF-токен из cookie в заголовке, как клиент. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        void fetchCsrfToken() throws IOException, InterruptedException {
            assertThat(get("/api/auth/csrf").statusCode()).isEqualTo(HTTP_NO_CONTENT);
        }

        HttpResponse<String> get(String path) throws IOException, InterruptedException {
            return send(HttpRequest.newBuilder(uri(path)).GET());
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            return postWithToken(path, json, cookie("XSRF-TOKEN"));
        }

        HttpResponse<String> postWithToken(String path, String json, String csrfToken)
                throws IOException, InterruptedException {
            HttpRequest.Builder request = HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(json));
            if (csrfToken != null) {
                request.header("X-XSRF-TOKEN", csrfToken);
            }
            return send(request);
        }

        String cookie(String name) {
            List<HttpCookie> stored = cookies.getCookieStore().get(uri("/"));
            return stored.stream().filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst().orElse(null);
        }

        HttpResponse<String> send(HttpRequest.Builder request) throws IOException, InterruptedException {
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }
}
