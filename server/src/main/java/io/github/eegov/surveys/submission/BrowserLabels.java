package io.github.eegov.surveys.submission;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.Base64;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Component;

/**
 * Устойчивая метка браузера для открытого режима опроса: 128 случайных бит в cookie {@value #COOKIE}. Метка не связана
 * с сессией и учётной записью, поэтому переживает вход, выход и истечение сессии. После очистки данных браузера
 * выдаётся новая метка, это принятое ограничение мягкого режима (ЛР1).
 *
 * <p>Cookie недоступна JavaScript (HttpOnly), уходит с чужих сайтов только при переходе по ссылке (SameSite=Lax).
 * Флаг Secure задаётся так же, как у cookie сессии: свойством {@code server.servlet.session.cookie.secure}, а без него
 * по протоколу запроса.
 */
@Component
class BrowserLabels {

    static final String COOKIE = "SURVEY_BROWSER";
    static final Duration MAX_AGE = Duration.ofDays(365);

    private static final String ATTRIBUTE = BrowserLabels.class.getName();
    private static final int LABEL_BYTES = 16;
    private static final Pattern FORMAT = Pattern.compile("[A-Za-z0-9_-]{22}");

    private final SecureRandom random = new SecureRandom();
    private final Base64.Encoder encoder = Base64.getUrlEncoder().withoutPadding();
    private final Boolean secure;

    BrowserLabels(@Value("${server.servlet.session.cookie.secure:#{null}}") Boolean secure) {
        this.secure = secure;
    }

    static boolean isValid(String label) {
        return label != null && FORMAT.matcher(label).matches();
    }

    /**
     * Метка браузера из cookie. Если cookie нет или значение некорректно, выдаёт новую метку и добавляет cookie
     * в ответ. В пределах одного запроса возвращает одну и ту же метку.
     */
    String resolve(HttpServletRequest request, HttpServletResponse response) {
        if (request.getAttribute(ATTRIBUTE) instanceof String issued) {
            return issued;
        }
        String label = fromCookie(request);
        if (label == null) {
            label = generate();
            ResponseCookie cookie = ResponseCookie.from(COOKIE, label)
                    .httpOnly(true)
                    .secure(secure != null ? secure : request.isSecure())
                    .sameSite("Lax")
                    .path("/")
                    .maxAge(MAX_AGE)
                    .build();
            response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
        }
        request.setAttribute(ATTRIBUTE, label);
        return label;
    }

    private static String fromCookie(HttpServletRequest request) {
        Cookie[] cookies = request.getCookies();
        if (cookies == null) {
            return null;
        }
        for (Cookie cookie : cookies) {
            if (COOKIE.equals(cookie.getName()) && isValid(cookie.getValue())) {
                return cookie.getValue();
            }
        }
        return null;
    }

    private String generate() {
        byte[] bytes = new byte[LABEL_BYTES];
        random.nextBytes(bytes);
        return encoder.encodeToString(bytes);
    }
}
