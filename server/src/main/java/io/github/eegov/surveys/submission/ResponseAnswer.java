package io.github.eegov.surveys.submission;

public record ResponseAnswer(long questionId, Long optionId, String textValue) {

    public ResponseAnswer {
        if ((optionId == null) == (textValue == null)) {
            throw new IllegalArgumentException("Укажите либо вариант, либо текст ответа");
        }
        if (textValue != null && textValue.isBlank()) {
            throw new IllegalArgumentException("Введите текст ответа");
        }
    }
}
