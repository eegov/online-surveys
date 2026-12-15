package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.auth.AuthUser;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Авторский HTTP API для вопросов с выбором одного или нескольких вариантов и их вариантов ответа
 * в черновике опроса. Все маршруты защищены серверной сессией и CSRF через
 * {@link io.github.eegov.surveys.auth.SecurityConfig}; идентификатор автора берётся только из {@link AuthUser}.
 */
@RestController
@RequestMapping("/api/surveys/{surveyId}/questions")
public class SurveyQuestionController {

    private final SurveyQuestionService questionService;

    public SurveyQuestionController(SurveyQuestionService questionService) {
        this.questionService = questionService;
    }

    @GetMapping
    public List<SurveyQuestion> list(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId) {
        return questionService.list(user.getId(), surveyId);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public SurveyQuestion addQuestion(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId,
            @RequestBody CreateQuestionRequest request) {
        return questionService.addQuestion(user.getId(), surveyId,
                request.type(), request.text(), request.options());
    }

    @PatchMapping("/{questionId}")
    public SurveyQuestion updateQuestion(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId,
            @PathVariable Long questionId, @RequestBody UpdateQuestionRequest request) {
        return questionService.updateQuestion(user.getId(), surveyId, questionId, request.type(), request.text());
    }

    @DeleteMapping("/{questionId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteQuestion(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId,
            @PathVariable Long questionId) {
        questionService.deleteQuestion(user.getId(), surveyId, questionId);
    }

    @PutMapping("/order")
    public List<SurveyQuestion> reorderQuestions(@AuthenticationPrincipal AuthUser user,
            @PathVariable Long surveyId, @RequestBody ReorderIdsRequest request) {
        return questionService.reorderQuestions(user.getId(), surveyId, request.ids());
    }

    @PostMapping("/{questionId}/options")
    @ResponseStatus(HttpStatus.CREATED)
    public SurveyQuestion addOption(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId,
            @PathVariable Long questionId, @RequestBody OptionTextRequest request) {
        return questionService.addOption(user.getId(), surveyId, questionId, request.text());
    }

    @PatchMapping("/{questionId}/options/{optionId}")
    public SurveyQuestion updateOption(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId,
            @PathVariable Long questionId, @PathVariable Long optionId, @RequestBody OptionTextRequest request) {
        return questionService.updateOption(user.getId(), surveyId, questionId, optionId, request.text());
    }

    @DeleteMapping("/{questionId}/options/{optionId}")
    public SurveyQuestion deleteOption(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId,
            @PathVariable Long questionId, @PathVariable Long optionId) {
        return questionService.deleteOption(user.getId(), surveyId, questionId, optionId);
    }

    @PutMapping("/{questionId}/options/order")
    public SurveyQuestion reorderOptions(@AuthenticationPrincipal AuthUser user, @PathVariable Long surveyId,
            @PathVariable Long questionId, @RequestBody ReorderIdsRequest request) {
        return questionService.reorderOptions(user.getId(), surveyId, questionId, request.ids());
    }
}
