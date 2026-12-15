package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.auth.AuthUser;
import java.util.List;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * GET /api/surveys: опросы вошедшего автора. Автор берётся из сессии, параметров у запроса нет.
 */
@RestController
public class SurveyListController {

    private final SurveySummaryRepository summaries;

    public SurveyListController(SurveySummaryRepository summaries) {
        this.summaries = summaries;
    }

    @GetMapping("/api/surveys")
    public List<SurveySummary> list(@AuthenticationPrincipal AuthUser user) {
        return summaries.findByAuthor(user.getId());
    }
}
