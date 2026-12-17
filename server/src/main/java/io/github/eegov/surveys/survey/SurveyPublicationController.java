package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.auth.AuthUser;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Авторские HTTP-операции управления публикацией опроса: просмотр состояния и ссылки,
 * публикация черновика, закрытие и повторное открытие приёма ответов.
 * Все маршруты защищены серверной сессией и CSRF через {@link io.github.eegov.surveys.auth.SecurityConfig}.
 */
@RestController
@RequestMapping("/api/surveys/{surveyId}")
public class SurveyPublicationController {

    private final SurveyPublicationService publicationService;

    public SurveyPublicationController(SurveyPublicationService publicationService) {
        this.publicationService = publicationService;
    }

    @GetMapping("/publication")
    public SurveyPublication getPublication(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId) {
        return publicationService.getPublication(user.getId(), surveyId);
    }

    @PostMapping("/publish")
    public SurveyPublication publish(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId) {
        return publicationService.publish(user.getId(), surveyId);
    }

    @PostMapping("/close")
    public SurveyPublication close(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId) {
        return publicationService.close(user.getId(), surveyId);
    }

    @PostMapping("/reopen")
    public SurveyPublication reopen(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId) {
        return publicationService.reopen(user.getId(), surveyId);
    }
}
