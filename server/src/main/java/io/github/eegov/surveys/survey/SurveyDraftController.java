package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.auth.AuthUser;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * HTTP-операции создания, чтения, редактирования и удаления черновика опроса.
 * Все маршруты защищены серверной сессией и CSRF через {@link io.github.eegov.surveys.auth.SecurityConfig};
 * идентификатор автора берётся только из {@link AuthUser}.
 */
@RestController
@RequestMapping("/api/surveys")
public class SurveyDraftController {

    private final SurveyDraftService draftService;

    public SurveyDraftController(SurveyDraftService draftService) {
        this.draftService = draftService;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public SurveyDraft create(@AuthenticationPrincipal AuthUser user, @RequestHeader HttpHeaders headers,
            @RequestBody SurveyDraftRequest request) {
        return draftService.create(verifiedAuthor(user, headers), request.title(), request.description(),
                request.requestedMode(), request.limitChange());
    }

    @GetMapping("/{id}")
    public SurveyDraft get(@AuthenticationPrincipal AuthUser user, @PathVariable Long id) {
        return draftService.get(user.getId(), id);
    }

    @PatchMapping("/{id}")
    public SurveyDraft update(@AuthenticationPrincipal AuthUser user, @PathVariable Long id,
            @RequestHeader HttpHeaders headers, @RequestBody SurveyDraftRequest request) {
        return draftService.update(verifiedAuthor(user, headers), id, request.title(), request.description(),
                request.requestedMode(), request.limitChange());
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@AuthenticationPrincipal AuthUser user, @PathVariable Long id,
            @RequestHeader HttpHeaders headers) {
        draftService.delete(verifiedAuthor(user, headers), id);
    }

    /** Заголовок подтверждает аккаунт, но не определяет владельца записи. */
    private static Long verifiedAuthor(AuthUser user, HttpHeaders headers) {
        var values = headers.getOrEmpty("X-Expected-User-Id");
        if (values.size() != 1 || !validUserId(values.getFirst())) {
            throw new InvalidSurveyException("Некорректный идентификатор аккаунта");
        }
        if (!user.getId().toString().equals(values.getFirst())) {
            throw new DraftSessionChangedException();
        }
        return user.getId();
    }

    private static boolean validUserId(String value) {
        if (!value.matches("[1-9][0-9]{0,18}")) {
            return false;
        }
        try {
            Long.parseLong(value);
            return true;
        } catch (NumberFormatException overflow) {
            return false;
        }
    }
}
