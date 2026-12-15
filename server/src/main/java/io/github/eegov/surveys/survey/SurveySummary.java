package io.github.eegov.surveys.survey;

/**
 * Строка списка опросов автора.
 *
 * @param id             идентификатор опроса
 * @param title          название
 * @param status         состояние опроса
 * @param completedCount число отправленных прохождений без тестовых прохождений автора
 */
public record SurveySummary(Long id, String title, SurveyStatus status, Long completedCount) {
}
