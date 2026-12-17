package io.github.eegov.surveys.statistics;

import io.github.eegov.surveys.survey.QuestionType;
import io.github.eegov.surveys.survey.AccessMode;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;

public record SurveyResults(String title, long completedCount, Reach reach, List<QuestionResult> questions) {

    /**
     * Показатели охвата по нетестовым прохождениям (исследование ЛР2, раздел 5). Респондент определяется ключом
     * прохождения; сами ключи в ответ не попадают. Без прохождений среднее и доля повторных равны {@code null}.
     *
     * @param uniqueRespondents     число различных ключей респондентов
     * @param averagePerRespondent  прохождений на одного респондента, два знака после запятой
     * @param repeatPercentage      доля прохождений, не первых для своего ключа, в процентах с двумя знаками
     * @param respondentsEstimated  в открытом режиме число респондентов оценивается сверху по меткам браузера
     */
    public record Reach(long uniqueRespondents, BigDecimal averagePerRespondent, BigDecimal repeatPercentage,
                        boolean respondentsEstimated) {

        private static final int SCALE = 2;
        private static final BigDecimal HUNDRED = BigDecimal.valueOf(100);

        static Reach of(long completed, long respondents, AccessMode mode) {
            boolean estimated = mode == AccessMode.OPEN;
            if (completed == 0) {
                return new Reach(0, null, null, estimated);
            }
            BigDecimal total = BigDecimal.valueOf(completed);
            BigDecimal average = total.divide(BigDecimal.valueOf(respondents), SCALE, RoundingMode.HALF_UP);
            BigDecimal repeats = BigDecimal.valueOf(completed - respondents).multiply(HUNDRED)
                    .divide(total, SCALE, RoundingMode.HALF_UP);
            return new Reach(respondents, average, repeats, estimated);
        }
    }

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
