package io.github.eegov.surveys.survey;

import java.util.List;

/**
 * Данные нового вопроса с выбором одного или нескольких вариантов ответа.
 *
 * @param type    тип вопроса ({@code SINGLE_CHOICE} или {@code MULTIPLE_CHOICE})
 * @param text    текст вопроса
 * @param options тексты вариантов ответа в исходном порядке (минимум один)
 */
public record CreateQuestionRequest(QuestionType type, String text, List<String> options) {
}
