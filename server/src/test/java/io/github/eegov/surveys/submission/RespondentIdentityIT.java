package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.survey.Survey;
import jakarta.persistence.EntityManager;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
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
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.security.web.csrf.CookieCsrfTokenRepository;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Идентификация респондента в настоящих HTTP-сессиях: cookie метки браузера, вход, выход, два браузера, два аккаунта,
 * гость и владелец опроса. Маршрут {@code /api/test-identity} есть только в этом тесте и возвращает вычисленную
 * идентичность: маршруты прохождения в задачу не входят.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import({RespondentIdentityIT.Routes.class, RespondentIdentityIT.IdentityController.class})
class RespondentIdentityIT {

    private static final String PASSWORD = "secret-password";
    private static final String BASE = "/api/test-identity/";
    private static final String FORGED = """
            {"test": true, "userId": 1, "respondentKey": "user:1", "authorId": 1, "key": "test:1"}
            """;

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @LocalServerPort
    private int port;

    @Autowired
    private JsonMapper jsonMapper;

    @Autowired
    private JdbcTemplate jdbc;

    private Browser owner;
    private long ownerId;
    private long open;
    private long closedToGuests;

    @BeforeEach
    void prepareSurveys() throws Exception {
        jdbc.update("delete from users");
        owner = new Browser();
        ownerId = owner.signIn("owner@example.com", true);
        open = jdbc.queryForObject("insert into survey (author_id, title, status) values (?, 'Открытый', 'PUBLISHED')"
                + " returning id", Long.class, ownerId);
        closedToGuests = jdbc.queryForObject("insert into survey (author_id, title, status, access_mode)"
                + " values (?, 'Для вошедших', 'PUBLISHED', 'AUTHENTICATED') returning id", Long.class, ownerId);
    }

    @Test
    void browsersGetDifferentStableAnonymousKeysAndRawLabelStaysInCookie() throws Exception {
        Browser first = new Browser();
        Browser second = new Browser();

        HttpResponse<String> issued = first.identify(open, "");
        assertThat(issued.headers().allValues("Set-Cookie")).anySatisfy(cookie -> assertThat(cookie)
                .startsWith(BrowserLabels.COOKIE + "=").contains("HttpOnly", "SameSite=Lax"));
        Identity identity = read(issued);
        HttpResponse<String> again = first.identify(open, "");
        assertThat(again.headers().allValues("Set-Cookie")).noneMatch(c -> c.startsWith(BrowserLabels.COOKIE));

        assertThat(read(again)).isEqualTo(identity);
        String label = first.cookie(BrowserLabels.COOKIE).orElseThrow();
        assertThat(identity.key()).startsWith("browser:").doesNotContain(label);
        assertThat(identity.userId()).isNull();
        assertThat(identity.test()).isFalse();
        assertThat(read(second.identify(open, "")).key()).isNotEqualTo(identity.key());
    }

    @Test
    void labelSurvivesLoginAndLogoutAndSignedInVisitorStaysAnonymousInOpenSurvey() throws Exception {
        Browser browser = new Browser();
        Identity guest = read(browser.identify(open, ""));

        browser.signIn("visitor@example.com", true);
        assertThat(read(browser.identify(open, ""))).isEqualTo(guest);
        assertThat(browser.post("/api/auth/logout", "").statusCode()).isEqualTo(HttpStatus.NO_CONTENT.value());
        browser.fetchCsrfToken();
        assertThat(read(browser.identify(open, ""))).isEqualTo(guest);
    }

    @Test
    void authenticatedSurveyIdentifiesAccountAcrossBrowsersAndRejectsGuest() throws Exception {
        Browser guest = new Browser();
        assertThat(guest.identify(closedToGuests, "").statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());

        Browser firstBrowser = new Browser();
        long first = firstBrowser.signIn("first@example.com", true);
        Browser secondBrowser = new Browser();
        secondBrowser.signIn("first@example.com", false);
        Browser other = new Browser();
        long second = other.signIn("second@example.com", true);

        Identity identity = read(firstBrowser.identify(closedToGuests, ""));
        assertThat(identity).isEqualTo(new Identity("user:" + first, first, false));
        assertThat(read(secondBrowser.identify(closedToGuests, ""))).isEqualTo(identity);
        assertThat(read(other.identify(closedToGuests, ""))).isEqualTo(new Identity("user:" + second, second, false));
        assertThat(identity.key()).doesNotContain("@", "first");
    }

    @Test
    void onlyOwnerStartsTestAttemptAndOwnPublicLinkGivesSameTestIdentity() throws Exception {
        Identity test = read(owner.post(BASE + closedToGuests + "/test", ""));
        assertThat(test).isEqualTo(new Identity("test:" + ownerId, ownerId, true));
        assertThat(read(owner.identify(closedToGuests, ""))).isEqualTo(test);
        assertThat(read(owner.identify(open, ""))).isEqualTo(test);

        Browser stranger = new Browser();
        stranger.signIn("stranger@example.com", true);
        assertThat(stranger.post(BASE + open + "/test", "").statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());
        assertThat(stranger.post(BASE + open + "/test", FORGED).statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());
        Browser guest = new Browser();
        assertThat(guest.post(BASE + open + "/test", FORGED).statusCode()).isEqualTo(HttpStatus.FORBIDDEN.value());
    }

    @Test
    void requestFieldsQueryAndHeadersCannotForgeIdentity() throws Exception {
        Browser visitor = new Browser();
        long visitorId = visitor.signIn("visitor@example.com", true);
        Identity plain = read(visitor.identify(closedToGuests, ""));

        HttpResponse<String> forged = visitor.send(BASE + closedToGuests + "?test=true&userId=" + ownerId
                + "&respondentKey=user:" + ownerId, FORGED, Map.of("X-User-Id", String.valueOf(ownerId),
                "X-Respondent-Key", "user:" + ownerId, "X-Test", "true"));

        assertThat(read(forged)).isEqualTo(plain).isEqualTo(new Identity("user:" + visitorId, visitorId, false));
        Browser guest = new Browser();
        Identity anonymous = read(guest.identify(open, ""));
        assertThat(read(guest.identify(open, FORGED))).isEqualTo(anonymous);
    }

    @Test
    void malformedLabelIsReplacedAndCopiedLabelMeansSameBrowser() throws Exception {
        Browser forged = new Browser();
        forged.setCookie(BrowserLabels.COOKIE, "user:" + ownerId);
        HttpResponse<String> replaced = forged.identify(open, "");
        String issued = replaced.headers().allValues("Set-Cookie").stream()
                .filter(c -> c.startsWith(BrowserLabels.COOKIE + "=")).findFirst().orElseThrow();
        assertThat(BrowserLabels.isValid(issued.substring(BrowserLabels.COOKIE.length() + 1, issued.indexOf(';'))))
                .isTrue();
        assertThat(read(replaced).key()).startsWith("browser:");

        Browser original = new Browser();
        Identity identity = read(original.identify(open, ""));
        Browser copy = new Browser();
        copy.setCookie(BrowserLabels.COOKIE, original.cookie(BrowserLabels.COOKIE).orElseThrow());
        assertThat(read(copy.identify(open, ""))).isEqualTo(identity);
    }

    private Identity read(HttpResponse<String> response) {
        assertThat(response.statusCode()).isEqualTo(HttpStatus.OK.value());
        return jsonMapper.readValue(response.body(), Identity.class);
    }

    private URI uri(String path) {
        return URI.create("http://localhost:" + port + path);
    }

    record Identity(String key, Long userId, boolean test) {
    }

    /** Цепочка только для тестового маршрута: гость допускается, CSRF и контекст входа общие с приложением. */
    @TestConfiguration
    static class Routes {

        @Bean
        @Order(Ordered.HIGHEST_PRECEDENCE)
        SecurityFilterChain testIdentityChain(HttpSecurity http, SecurityContextRepository contextRepository,
                CookieCsrfTokenRepository csrfTokenRepository) {
            http.securityMatcher(BASE + "**")
                    .authorizeHttpRequests(requests -> requests.anyRequest().permitAll())
                    .csrf(csrf -> csrf.spa().csrfTokenRepository(csrfTokenRepository))
                    .securityContext(context -> context.securityContextRepository(contextRepository))
                    .requestCache(AbstractHttpConfigurer::disable);
            return http.build();
        }
    }

    @RestController
    @RequestMapping(BASE)
    static class IdentityController {

        private final EntityManager entities;
        private final RespondentIdentities identities;
        private final BrowserLabels labels;

        IdentityController(EntityManager entities, RespondentIdentities identities, BrowserLabels labels) {
            this.entities = entities;
            this.identities = identities;
            this.labels = labels;
        }

        @PostMapping("{surveyId}")
        @Transactional(readOnly = true)
        public RespondentIdentity respondent(@PathVariable long surveyId, @AuthenticationPrincipal AuthUser user,
                @RequestBody(required = false) Map<String, Object> ignored, HttpServletRequest request,
                HttpServletResponse response) {
            return identities.respondent(entities.find(Survey.class, surveyId), user,
                    labels.resolve(request, response));
        }

        @PostMapping("{surveyId}/test")
        @Transactional(readOnly = true)
        public RespondentIdentity authorTest(@PathVariable long surveyId, @AuthenticationPrincipal AuthUser user,
                @RequestBody(required = false) Map<String, Object> ignored) {
            return identities.authorTest(entities.find(Survey.class, surveyId), user);
        }

        @ExceptionHandler(SecurityException.class)
        ResponseEntity<Map<String, String>> forbidden(SecurityException e) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("code", e.getClass().getSimpleName()));
        }
    }

    /** HTTP-клиент с хранилищем cookie, отправляет CSRF-токен из cookie в заголовке. */
    private final class Browser {

        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();

        Browser() throws IOException, InterruptedException {
            fetchCsrfToken();
        }

        void fetchCsrfToken() throws IOException, InterruptedException {
            HttpRequest request = HttpRequest.newBuilder(uri("/api/auth/csrf")).GET().build();
            assertThat(client.send(request, HttpResponse.BodyHandlers.ofString()).statusCode())
                    .isEqualTo(HttpStatus.NO_CONTENT.value());
        }

        long signIn(String login, boolean register) throws IOException, InterruptedException {
            String credentials = jsonMapper.writeValueAsString(Map.of("login", login, "password", PASSWORD));
            if (register) {
                assertThat(post("/api/auth/register", credentials).statusCode()).isEqualTo(HttpStatus.CREATED.value());
            }
            HttpResponse<String> loginResponse = post("/api/auth/login", credentials);
            assertThat(loginResponse.statusCode()).isEqualTo(HttpStatus.OK.value());
            JsonNode user = jsonMapper.readTree(loginResponse.body());
            return user.get("id").asLong();
        }

        HttpResponse<String> identify(long surveyId, String body) throws IOException, InterruptedException {
            return post(BASE + surveyId, body);
        }

        HttpResponse<String> post(String path, String json) throws IOException, InterruptedException {
            return send(path, json, Map.of());
        }

        HttpResponse<String> send(String path, String json, Map<String, String> headers)
                throws IOException, InterruptedException {
            HttpRequest.Builder request = HttpRequest.newBuilder(uri(path))
                    .header("Content-Type", "application/json")
                    .header("X-XSRF-TOKEN", cookie("XSRF-TOKEN").orElse(""))
                    .POST(HttpRequest.BodyPublishers.ofString(json));
            headers.forEach(request::header);
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }

        void setCookie(String name, String value) {
            HttpCookie cookie = new HttpCookie(name, value);
            cookie.setPath("/");
            cookie.setVersion(0);
            cookies.getCookieStore().add(uri("/"), cookie);
        }

        Optional<String> cookie(String name) {
            List<HttpCookie> stored = cookies.getCookieStore().get(uri("/"));
            return stored.stream().filter(cookie -> cookie.getName().equals(name))
                    .map(HttpCookie::getValue).findFirst();
        }
    }
}
