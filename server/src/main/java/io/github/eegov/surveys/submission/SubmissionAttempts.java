package io.github.eegov.surveys.submission;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.github.eegov.surveys.submission.SubmissionService.Attempt;
import java.time.Clock;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * Связка открытия формы и отправки по непрозрачному ключу для HTTP-слоя. Клиент получает форму и ключ, а при отправке
 * передаёт ключ и ответы. Номер прохождения и респондент берутся только из сессии, проверки доступа повторяет
 * {@link SubmissionService} при каждой отправке.
 *
 * <p>Отдельный бин нужен, чтобы вызовы {@link SubmissionService} шли через транзакционный прокси.
 */
@Component
class SubmissionAttempts {

    private final SubmissionService service;
    private final Clock clock;

    @Autowired
    SubmissionAttempts(SubmissionService service) {
        this(service, Clock.systemUTC());
    }

    SubmissionAttempts(SubmissionService service, Clock clock) {
        this.service = service;
        this.clock = clock;
    }

    /** Открытая форма: всё, что можно отдать клиенту. */
    record OpenedForm(String key, ResponseSurvey form, @JsonInclude(JsonInclude.Include.NON_DEFAULT) boolean test) {
    }

    /** Проверяет доступ, резервирует номер прохождения и запоминает форму в сессии. В базу ничего не пишет. */
    OpenedForm open(SessionAttempts attempts, long surveyId, SubmissionAccess access) {
        Attempt attempt = service.open(surveyId, access);
        return new OpenedForm(attempts.add(attempt, clock.instant()), attempt.form(), attempt.test());
    }

    /**
     * Сохраняет ответы формы с ключом {@code key}. Повтор уже принятой отправки с теми же ответами подтверждается без
     * новой записи, в том числе после закрытия опроса и исчерпания попыток.
     *
     * @throws FormExpiredException ключ неизвестен в этой сессии, просрочен или выдан для другого опроса
     * @throws AnswersAlreadySubmittedException по ключу уже приняты другие ответы
     */
    void submit(SessionAttempts attempts, long surveyId, String key, SubmissionAccess access,
            List<ResponseAnswer> answers) {
        Attempt attempt = attempts.find(key, surveyId, clock.instant()).orElseThrow(FormExpiredException::new);
        service.submit(attempt, access, answers);
        attempts.accept(key, clock.instant());
    }
}
