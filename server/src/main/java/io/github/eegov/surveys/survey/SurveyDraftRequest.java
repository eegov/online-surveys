package io.github.eegov.surveys.survey;

/**
 * Данные черновика опроса при создании и сохранении через HTTP.
 * Валидацию названия (длина в символах Unicode и неразрывные пробелы) и нормализацию описания
 * выполняет {@link SurveyDraftService}.
 *
 * @param title       название опроса
 * @param description описание опроса (может быть {@code null} или пустым)
 */
public record SurveyDraftRequest(String title, String description) {
}
