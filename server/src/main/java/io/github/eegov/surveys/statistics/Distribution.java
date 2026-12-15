package io.github.eegov.surveys.statistics;

import io.github.eegov.surveys.statistics.SurveyResults.DistributionRow;
import io.github.eegov.surveys.statistics.SurveyResults.RowKind;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.stream.IntStream;

final class Distribution {

    private static final int HUNDREDTHS_PER_WHOLE = 10_000;
    private static final int SCALE = 2;

    private final List<Count> counts = new ArrayList<>();
    private long total;

    void addOption(long optionId, String text, long count) {
        counts.add(new Count(text, count, RowKind.OPTION, optionId));
        total += count;
    }

    void addOther(long count) {
        addSummary("Другое", "свой ответ", RowKind.OTHER, count);
    }

    private void addSummary(String label, String detail, RowKind kind, long count) {
        String text = label;
        int suffix = 1;
        while (hasLabel(text)) {
            String number = suffix == 1 ? "" : " " + suffix;
            text = label + " (" + detail + number + ")";
            suffix++;
        }
        counts.add(new Count(text, count, kind, null));
        total += count;
    }

    private boolean hasLabel(String text) {
        return counts.stream().anyMatch(row -> row.text().strip().equalsIgnoreCase(text));
    }

    void includeSkipped(long completedCount) {
        if (completedCount > total) {
            addSummary("Без ответа", "пропуск", RowKind.SKIPPED, completedCount - total);
        }
    }

    List<DistributionRow> rows() {
        int[] shares = new int[counts.size()];
        if (total > 0) {
            int remaining = HUNDREDTHS_PER_WHOLE;
            long[] remainders = new long[counts.size()];
            for (int i = 0; i < counts.size(); i++) {
                long scaled = counts.get(i).count() * HUNDREDTHS_PER_WHOLE;
                shares[i] = (int) (scaled / total);
                remainders[i] = scaled % total;
                remaining -= shares[i];
            }
            IntStream.range(0, counts.size()).boxed()
                    .sorted(Comparator.<Integer>comparingLong(i -> remainders[i]).reversed())
                    .limit(remaining)
                    .forEach(i -> shares[i]++);
        }
        return IntStream.range(0, counts.size())
                .mapToObj(i -> counts.get(i).row(shares[i]))
                .toList();
    }

    private record Count(String text, long count, RowKind kind, Long optionId) {
        DistributionRow row(int share) {
            return new DistributionRow(text, count, BigDecimal.valueOf(share, SCALE), kind, optionId);
        }
    }
}
