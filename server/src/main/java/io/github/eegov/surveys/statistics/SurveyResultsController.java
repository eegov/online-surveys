package io.github.eegov.surveys.statistics;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.common.ErrorResponse;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
public class SurveyResultsController {

    private final SurveyStatisticsService statistics;

    public SurveyResultsController(SurveyStatisticsService statistics) {
        this.statistics = statistics;
    }

    @GetMapping("/api/surveys/{id}/results")
    public ResponseEntity<?> results(@AuthenticationPrincipal AuthUser user, @PathVariable long id,
            @RequestHeader HttpHeaders headers) {
        long expectedId = expectedUserId(headers);
        if (user.getId() != expectedId) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                    .body(new ErrorResponse("SESSION_CHANGED", "Аккаунт изменился"));
        }
        SurveyResults results = statistics.get(user.getId(), id)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore().cachePrivate()).body(results);
    }

    /** Сверяем подпись страницы с текущей сессией. Владельца для запроса определяет только AuthUser. */
    private static long expectedUserId(HttpHeaders headers) {
        var values = headers.getOrEmpty("X-Expected-User-Id");
        if (values.size() != 1) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        String value = values.getFirst();
        try {
            long id = Long.parseLong(value);
            if (id > 0 && Long.toString(id).equals(value)) {
                return id;
            }
        } catch (NumberFormatException invalid) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, null, invalid);
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
    }
}
