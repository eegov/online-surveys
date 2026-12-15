package io.github.eegov.surveys.statistics;

import io.github.eegov.surveys.survey.QuestionType;
import java.math.BigDecimal;
import java.util.List;

public record SurveyResults(String title, long completedCount, List<QuestionResult> questions) {

    public sealed interface QuestionResult permits TextResult, ChoiceResult {
        long id();

        String text();

        QuestionType type();
    }

    public record TextResult(long id, String text, QuestionType type, List<String> answers)
            implements QuestionResult {
    }

    public record ChoiceResult(long id, String text, QuestionType type, PercentageBase percentageBase,
                               List<DistributionRow> distribution, List<String> otherAnswers)
            implements QuestionResult {
    }

    public enum PercentageBase {
        SUBMISSIONS, ANSWERS
    }

    public enum RowKind {
        OPTION, OTHER, SKIPPED
    }

    public record DistributionRow(String text, long count, BigDecimal percentage, RowKind kind, Long optionId) {
    }
}
