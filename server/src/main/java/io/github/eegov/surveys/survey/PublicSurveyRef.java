package io.github.eegov.surveys.survey;

/**
 * Минимальные метаданные опубликованного или закрытого опроса, найденного по публичному идентификатору.
 * Не содержит вопросов, вариантов ответа и персональных данных автора; предназначен для внутренних
 * сервисов проверки доступности и прохождения опроса (ONL-19, ONL-30, ONL-31).
 */
public record PublicSurveyRef(
        Long surveyId,
        String publicId,
        String title,
        String description,
        SurveyStatus status,
        AccessMode accessMode,
        Integer attemptLimit) {
}
