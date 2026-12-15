package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.submission.SubmissionAttempts.OpenedForm;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Маршруты респондента для страницы {@code /s/{publicId}}. Доступны гостю ({@code SecurityConfig}), CSRF обязателен.
 * Респондента, доступность опроса и лимит вычисляет сервер; тело запроса задаёт только ключ формы и ответы.
 */
@RestController
@RequestMapping(PublicSurveyController.PATH)
class PublicSurveyController {

    static final String PATH = "/api/public/surveys/{publicId}";
    static final String SUBMISSIONS = "/submissions";

    private final PublicSurveyForms forms;
    private final RespondentIdentities identities;
    private final SubmissionLimits limits;
    private final BrowserLabels labels;

    PublicSurveyController(PublicSurveyForms forms, RespondentIdentities identities, SubmissionLimits limits,
            BrowserLabels labels) {
        this.forms = forms;
        this.identities = identities;
        this.limits = limits;
        this.labels = labels;
    }

    /** Открывает новую форму: проверяет доступность и лимит, выдаёт ключ и вопросы. */
    @PostMapping
    OpenedForm open(@PathVariable String publicId, @AuthenticationPrincipal AuthUser user,
            HttpServletRequest request, HttpServletResponse response) {
        return forms.open(SessionAttempts.of(request.getSession()), publicId, access(user, request, response));
    }

    /** Принимает ответы формы; повтор принятой формы с теми же ответами подтверждается без новой записи. */
    @PostMapping(SUBMISSIONS)
    Accepted submit(@PathVariable String publicId, @RequestBody SubmitRequest body,
            @AuthenticationPrincipal AuthUser user, HttpServletRequest request, HttpServletResponse response) {
        if (body.answers() == null) {
            throw new IllegalArgumentException("Не переданы ответы");
        }
        forms.submit(SessionAttempts.of(request.getSession()), publicId, body.key(), access(user, request, response),
                body.answers());
        return new Accepted(true);
    }

    private SubmissionAccess access(AuthUser user, HttpServletRequest request, HttpServletResponse response) {
        return IdentifiedAccess.respondent(identities, limits, user, labels.resolve(request, response));
    }

    record SubmitRequest(String key, List<ResponseAnswer> answers) {
    }

    record Accepted(boolean accepted) {
    }
}
