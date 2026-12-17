package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.survey.AccessMode;
import io.github.eegov.surveys.survey.Survey;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import org.springframework.stereotype.Component;

/**
 * Идентификация респондента по режиму опроса (ЛР1). Всё вычисляется на сервере из опроса, вошедшего пользователя
 * сессии и метки браузера из cookie. Поля запроса не участвуют.
 *
 * <ul>
 *   <li>Открытый режим: респондент определяется меткой браузера, ключ {@code browser:<SHA-256 метки>}.
 *       Прохождение анонимное, {@code user_id} не заполняется, даже если посетитель вошёл.</li>
 *   <li>Режим «только для авторизованных»: респондент определяется учётной записью, ключ {@code user:<id>},
 *       {@code user_id} заполняется. Гостю отказ.</li>
 *   <li>Тестовое прохождение запускает автор из редактора, отдельным маршрутом, с ключом {@code test:<id>}. Другому
 *       пользователю и гостю отказ.</li>
 *   <li>Вошедший автор, который отправляет форму по собственной публичной ссылке, в любом режиме получает ту же
 *       тестовую идентичность (исследование ЛР2, раздел 5): его ответы не попадают в статистику и не расходуют лимит.
 *       Автор без входа неотличим от гостя и учитывается как обычный респондент.</li>
 * </ul>
 */
@Component
class RespondentIdentities {

    static final String BROWSER_PREFIX = "browser:";
    static final String USER_PREFIX = "user:";
    static final String TEST_PREFIX = "test:";

    private final Base64.Encoder encoder = Base64.getUrlEncoder().withoutPadding();

    /** Респондент обычного прохождения по публичной ссылке. */
    RespondentIdentity respondent(Survey survey, AuthUser user, String browserLabel) {
        if (user != null && isAuthor(survey, user)) {
            return authorTest(survey, user);
        }
        if (survey.getAccessMode() == AccessMode.AUTHENTICATED) {
            if (user == null) {
                throw new LoginRequiredException();
            }
            return new RespondentIdentity(USER_PREFIX + user.getId(), user.getId(), false);
        }
        if (!BrowserLabels.isValid(browserLabel)) {
            throw new IllegalArgumentException("Нет метки браузера");
        }
        return new RespondentIdentity(BROWSER_PREFIX + digest(browserLabel), null, false);
    }

    /** Тестовое прохождение, запущенное автором опроса из редактора. */
    RespondentIdentity authorTest(Survey survey, AuthUser user) {
        if (user == null) {
            throw new LoginRequiredException();
        }
        if (!isAuthor(survey, user)) {
            throw new NotSurveyAuthorException();
        }
        return new RespondentIdentity(TEST_PREFIX + user.getId(), user.getId(), true);
    }

    private static boolean isAuthor(Survey survey, AuthUser user) {
        return survey.getAuthor().getId().equals(user.getId());
    }

    private String digest(String label) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(label.getBytes(StandardCharsets.US_ASCII));
            return encoder.encodeToString(hash);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 недоступен", e);
        }
    }
}
