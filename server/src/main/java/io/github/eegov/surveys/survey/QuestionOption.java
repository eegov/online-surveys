package io.github.eegov.surveys.survey;

/**
 * Вариант ответа на вопрос с выбором.
 */
public record QuestionOption(Long id, String text) {

    static QuestionOption of(AnswerOption option) {
        return new QuestionOption(option.getId(), option.getText());
    }
}
