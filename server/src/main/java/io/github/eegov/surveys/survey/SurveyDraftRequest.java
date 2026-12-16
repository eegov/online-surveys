package io.github.eegov.surveys.survey;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonSetter;

/**
 * Данные черновика опроса при создании и сохранении через HTTP.
 * Валидацию названия (длина в символах Unicode и неразрывные пробелы) и нормализацию описания
 * выполняет {@link SurveyDraftService}.
 */
public class SurveyDraftRequest {

    @JsonProperty
    private String title;
    @JsonProperty
    private String description;
    @JsonProperty
    private String accessMode;
    private boolean hasLimit;
    private Object rawLimit;

    String title() {
        return title;
    }

    String description() {
        return description;
    }

    // При отсутствии поля Jackson не вызывает setter. Явный null снимает ограничение.
    @JsonSetter("attemptLimit")
    void setAttemptLimit(Object value) {
        hasLimit = true;
        rawLimit = value;
    }

    SurveyDraftService.LimitChange limitChange() {
        if (!hasLimit) {
            return null;
        }
        if (rawLimit != null && !(rawLimit instanceof Integer)) {
            throw new InvalidSurveyException("Лимит должен быть целым числом от 1 до 2147483647");
        }
        return new SurveyDraftService.LimitChange((Integer) rawLimit);
    }

    AccessMode requestedMode() {
        if (accessMode == null) {
            return null;
        }
        try {
            return AccessMode.valueOf(accessMode);
        } catch (IllegalArgumentException ex) {
            throw new InvalidSurveyException("Неизвестный режим доступа");
        }
    }
}
