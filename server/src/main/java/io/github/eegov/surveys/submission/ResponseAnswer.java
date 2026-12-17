package io.github.eegov.surveys.submission;

public record ResponseAnswer(long questionId, Long optionId, String textValue) {

    private static final int MAX_TEXT_LENGTH = 4000;

    public ResponseAnswer {
        if (textValue != null && textValue.length() > MAX_TEXT_LENGTH) {
            throw new IllegalArgumentException("Сократите ответ до " + MAX_TEXT_LENGTH + " символов");
        }
        if ((optionId == null) == (textValue == null)) {
            throw new IllegalArgumentException("Укажите либо вариант, либо текст ответа");
        }
        if (textValue != null && textValue.isBlank()) {
            throw new IllegalArgumentException("Введите текст ответа");
        }
    }
}
