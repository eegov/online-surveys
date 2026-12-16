package io.github.eegov.surveys.survey;

import java.util.List;

/**
 * Данные изменения текста и типа вопроса.
 *
 * @param type новый тип вопроса
 * @param text новый текст вопроса
 * @param options при переходе из TEXT начальные варианты, при переходе в TEXT пустой список
 * @param allowOther разрешить дополнительный текстовый ответ, отсутствие сохраняет настройку
 * @param required респондент должен ответить на вопрос, отсутствие сохраняет настройку
 */
public record UpdateQuestionRequest(QuestionType type, String text, List<String> options, Boolean allowOther,
        Boolean required) {
}
