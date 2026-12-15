package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.common.ErrorResponse;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/**
 * GET /api/surveys: опросы вошедшего автора. Автор берётся только из сессии.
 * Заголовок клиента позволяет отклонить чтение, если после проверки сессии сменился пользователь.
 */
@RestController
public class SurveyListController {

    private final SurveySummaryRepository summaries;

    public SurveyListController(SurveySummaryRepository summaries) {
        this.summaries = summaries;
    }

    @GetMapping("/api/surveys")
    public ResponseEntity<Object> list(
            @AuthenticationPrincipal AuthUser user,
            @RequestHeader(value = "X-Expected-User-Id", required = false) String expectedId) {
        if (expectedId != null && !user.getId().toString().equals(expectedId)) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                    .body(new ErrorResponse("SESSION_CHANGED", "Аккаунт изменился"));
        }
        return ResponseEntity.ok(summaries.findByAuthor(user.getId()));
    }
}
