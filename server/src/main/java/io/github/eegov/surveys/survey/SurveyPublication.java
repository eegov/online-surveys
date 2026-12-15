package io.github.eegov.surveys.survey;

/**
 * Состояние публикации опроса и относительный путь для респондентов без привязки к домену.
 * У черновика {@code publicId} и {@code publicPath} равны {@code null}.
 */
public record SurveyPublication(
        Long surveyId,
        SurveyStatus status,
        String publicId,
        String publicPath) {

    /** Относительный префикс клиентского маршрута прохождения опроса по публичному идентификатору. */
    public static final String RESPONDENT_PATH_PREFIX = "/s/";

    static SurveyPublication of(Survey survey) {
        String publicId = survey.getPublicId();
        String publicPath = publicId == null ? null : RESPONDENT_PATH_PREFIX + publicId;
        return new SurveyPublication(survey.getId(), survey.getStatus(), publicId, publicPath);
    }
}
