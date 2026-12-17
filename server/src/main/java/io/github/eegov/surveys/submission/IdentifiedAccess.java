package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.survey.Survey;
import java.util.function.Function;

/**
 * {@link SubmissionAccess} на основе идентификации респондента (ONL-32) и лимита прохождений (ONL-33). Респондент
 * вычисляется заново при открытии формы и при каждой отправке, поэтому смена входа между ними отклоняется
 * {@link SubmissionService}. Лимит проверяется в транзакции {@link SubmissionService} под её блокировкой опроса.
 * Доступность опроса (ONL-19) здесь не проверяется.
 */
final class IdentifiedAccess implements SubmissionAccess {

    private final Function<Survey, RespondentIdentity> identify;
    private final SubmissionLimits limits;

    private IdentifiedAccess(Function<Survey, RespondentIdentity> identify, SubmissionLimits limits) {
        this.identify = identify;
        this.limits = limits;
    }

    /** Обычное прохождение по публичной ссылке. */
    static IdentifiedAccess respondent(RespondentIdentities identities, SubmissionLimits limits, AuthUser user,
            String browserLabel) {
        return new IdentifiedAccess(survey -> identities.respondent(survey, user, browserLabel), limits);
    }

    /** Тестовое прохождение автора из редактора. */
    static IdentifiedAccess authorTest(RespondentIdentities identities, SubmissionLimits limits, AuthUser user) {
        return new IdentifiedAccess(survey -> identities.authorTest(survey, user), limits);
    }

    @Override
    public Respondent requireRespondent(Survey survey) {
        RespondentIdentity identity = identify.apply(survey);
        return new Respondent(identity.key(), identity.userId(), identity.test());
    }

    @Override
    public void requireNewAttempt(Survey survey, Respondent respondent) {
        limits.requireWithinLimit(survey, respondent.key(), respondent.test());
    }
}
