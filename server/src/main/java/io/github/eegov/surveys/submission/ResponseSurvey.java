package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.survey.QuestionType;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

public record ResponseSurvey(long id, String title, String description, List<Question> questions) {

    public record Option(long id, String text) {
    }

    public record Question(long id, String text, QuestionType type, boolean required,
                           boolean allowOther, List<Option> options) {

        void validate(List<ResponseAnswer> answers) {
            if (required && answers.isEmpty()) {
                throw new IllegalArgumentException("Пропущен обязательный вопрос");
            }
            if (type != QuestionType.MULTIPLE_CHOICE && answers.size() > 1) {
                throw new IllegalArgumentException("Допустим только один ответ");
            }
            Set<Long> selected = new HashSet<>();
            for (ResponseAnswer answer : answers) {
                if (!selected.add(answer.optionId())) {
                    throw new IllegalArgumentException("Вариант выбран повторно");
                }
                validateValue(answer);
            }
        }

        private void validateValue(ResponseAnswer answer) {
            if (answer.optionId() == null) {
                if (type != QuestionType.TEXT && !allowOther) {
                    throw new IllegalArgumentException("Свободный ответ недоступен");
                }
            } else if (type == QuestionType.TEXT
                    || options.stream().noneMatch(option -> option.id() == answer.optionId())) {
                throw new IllegalArgumentException("Вариант не относится к вопросу");
            }
        }
    }

    void validate(List<ResponseAnswer> answers) {
        Map<Long, List<ResponseAnswer>> grouped = answers.stream()
                .collect(Collectors.groupingBy(ResponseAnswer::questionId));
        for (Question question : questions) {
            question.validate(grouped.getOrDefault(question.id(), List.of()));
            grouped.remove(question.id());
        }
        if (!grouped.isEmpty()) {
            throw new IllegalArgumentException("Вопрос не относится к опросу");
        }
    }
}
