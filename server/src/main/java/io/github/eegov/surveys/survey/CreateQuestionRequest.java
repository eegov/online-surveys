package io.github.eegov.surveys.survey;

import java.util.List;

/**
 * Данные нового вопроса.
 *
 * @param type    тип вопроса
 * @param text    текст вопроса
 * @param options тексты вариантов выбора, для TEXT список пуст
 * @param allowOther разрешить дополнительный текстовый ответ
 * @param required респондент должен ответить на вопрос, отсутствие означает необязательный вопрос
 */
public record CreateQuestionRequest(QuestionType type, String text, List<String> options, Boolean allowOther,
        Boolean required) {
}
