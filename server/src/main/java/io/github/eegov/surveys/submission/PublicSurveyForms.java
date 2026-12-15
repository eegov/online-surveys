package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.submission.SubmissionAttempts.OpenedForm;
import io.github.eegov.surveys.survey.PublicSurveyRef;
import io.github.eegov.surveys.survey.SurveyPublicationService;
import java.util.List;
import org.springframework.stereotype.Component;

/**
 * Открытие и отправка формы по публичной ссылке опроса. Опрос ищется по {@code publicId}: черновик, неизвестная и
 * некорректная ссылка неотличимы и дают {@link SurveyDenial#UNPUBLISHED}. Остальные причины (закрыт, нужен вход,
 * лимит) решает {@link SubmissionService} в своей транзакции под блокировкой опроса, поэтому статус из поиска здесь
 * не используется.
 */
@Component
class PublicSurveyForms {

    private final SurveyPublicationService publications;
    private final SubmissionAttempts attempts;

    PublicSurveyForms(SurveyPublicationService publications, SubmissionAttempts attempts) {
        this.publications = publications;
        this.attempts = attempts;
    }

    OpenedForm open(SessionAttempts session, String publicId, SubmissionAccess access) {
        return attempts.open(session, surveyId(publicId), access);
    }

    void submit(SessionAttempts session, String publicId, String key, SubmissionAccess access,
            List<ResponseAnswer> answers) {
        attempts.submit(session, surveyId(publicId), key, access, answers);
    }

    private long surveyId(String publicId) {
        return publications.findByPublicId(publicId).map(PublicSurveyRef::surveyId)
                .orElseThrow(() -> new SurveyUnavailableException(SurveyDenial.UNPUBLISHED));
    }
}
