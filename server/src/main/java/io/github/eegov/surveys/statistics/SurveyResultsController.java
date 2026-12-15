package io.github.eegov.surveys.statistics;

import io.github.eegov.surveys.auth.AuthUser;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
public class SurveyResultsController {

    private final SurveyStatisticsService statistics;

    public SurveyResultsController(SurveyStatisticsService statistics) {
        this.statistics = statistics;
    }

    @GetMapping("/api/surveys/{id}/results")
    public ResponseEntity<SurveyResults> results(@AuthenticationPrincipal AuthUser user, @PathVariable long id) {
        SurveyResults results = statistics.get(user.getId(), id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore().cachePrivate()).body(results);
    }
}
