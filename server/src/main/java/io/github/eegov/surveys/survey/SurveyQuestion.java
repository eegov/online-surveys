package io.github.eegov.surveys.survey;

import java.util.List;

/**
 * Вопрос опроса для редактора: варианты ответа перечислены в заданном автором порядке.
 */
public record SurveyQuestion(Long id, QuestionType type, String text, List<QuestionOption> options,
        boolean allowOther, boolean required) {

    public SurveyQuestion {
        options = List.copyOf(options);
    }

    static SurveyQuestion of(Question question, List<AnswerOption> orderedOptions) {
        return new SurveyQuestion(question.getId(), question.getType(), question.getText(),
                orderedOptions.stream().map(QuestionOption::of).toList(), question.isAllowOther(),
                question.isRequired());
    }
}
