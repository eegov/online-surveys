package io.github.eegov.surveys.survey;

/**
 * Данные изменения текста и типа вопроса с выбором вариантов.
 *
 * @param type новый тип вопроса ({@code SINGLE_CHOICE} или {@code MULTIPLE_CHOICE})
 * @param text новый текст вопроса
 */
public record UpdateQuestionRequest(QuestionType type, String text) {
}
