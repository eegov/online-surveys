package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;

import jakarta.servlet.http.Cookie;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class BrowserLabelsTest {

    private static final String VALID = "AAAAAAAAAAAAAAAAAAAAAA";

    private final BrowserLabels labels = new BrowserLabels(null);

    @Test
    void issuesNewHttpOnlyLaxLabelOnceWhenCookieIsMissing() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        MockHttpServletResponse response = new MockHttpServletResponse();

        String label = labels.resolve(request, response);

        assertThat(BrowserLabels.isValid(label)).isTrue();
        assertThat(labels.resolve(request, response)).isEqualTo(label);
        List<String> cookies = response.getHeaders(HttpHeaders.SET_COOKIE);
        assertThat(cookies).hasSize(1);
        assertThat(cookies.getFirst()).startsWith(BrowserLabels.COOKIE + "=" + label + ";")
                .contains("Path=/", "Max-Age=" + BrowserLabels.MAX_AGE.toSeconds(), "HttpOnly", "SameSite=Lax")
                .doesNotContain("Secure");
    }

    @Test
    void keepsValidLabelFromCookie() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setCookies(new Cookie("other", "x"), new Cookie(BrowserLabels.COOKIE, VALID));
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertThat(labels.resolve(request, response)).isEqualTo(VALID);
        assertThat(response.getHeaders(HttpHeaders.SET_COOKIE)).isEmpty();
    }

    @Test
    void replacesMalformedLabel() {
        for (String forged : List.of("", "short", VALID + "A", VALID.substring(1) + "+", VALID.substring(1) + "=",
                VALID.substring(1) + " ", "user:1", "../AAAAAAAAAAAAAAAAAAA")) {
            MockHttpServletRequest request = new MockHttpServletRequest();
            request.setCookies(new Cookie(BrowserLabels.COOKIE, forged));
            MockHttpServletResponse response = new MockHttpServletResponse();

            String label = labels.resolve(request, response);

            assertThat(label).isNotEqualTo(forged).matches("[A-Za-z0-9_-]{22}");
            assertThat(response.getHeaders(HttpHeaders.SET_COOKIE)).hasSize(1);
        }
        assertThat(BrowserLabels.isValid(null)).isFalse();
    }

    @Test
    void secureFlagFollowsSessionCookieSettingOrRequestProtocol() {
        assertThat(issuedCookie(new BrowserLabels(null), true)).contains("Secure");
        assertThat(issuedCookie(new BrowserLabels(true), false)).contains("Secure");
        assertThat(issuedCookie(new BrowserLabels(false), true)).doesNotContain("Secure");
    }

    @Test
    void labelsAreRandom() {
        String first = labels.resolve(new MockHttpServletRequest(), new MockHttpServletResponse());
        String second = labels.resolve(new MockHttpServletRequest(), new MockHttpServletResponse());
        assertThat(first).isNotEqualTo(second);
    }

    private static String issuedCookie(BrowserLabels labels, boolean secureRequest) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setSecure(secureRequest);
        MockHttpServletResponse response = new MockHttpServletResponse();
        labels.resolve(request, response);
        return response.getHeader(HttpHeaders.SET_COOKIE);
    }
}
