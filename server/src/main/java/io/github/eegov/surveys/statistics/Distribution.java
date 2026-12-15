package io.github.eegov.surveys.statistics;

import io.github.eegov.surveys.statistics.SurveyResults.DistributionRow;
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

    void add(String text, long count) {
        counts.add(new Count(text, count));
        total += count;
    }

    void includeSkipped(long completedCount) {
        if (completedCount > total) {
            add("Без ответа", completedCount - total);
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
                .mapToObj(i -> new DistributionRow(counts.get(i).text(), counts.get(i).count(),
                        BigDecimal.valueOf(shares[i], SCALE)))
                .toList();
    }

    private record Count(String text, long count) {
    }
}
