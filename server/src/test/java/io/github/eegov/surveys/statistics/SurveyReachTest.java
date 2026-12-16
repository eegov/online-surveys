package io.github.eegov.surveys.statistics;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.statistics.SurveyResults.Reach;
import io.github.eegov.surveys.survey.AccessMode;
import java.math.BigDecimal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class SurveyReachTest {

    @ParameterizedTest
    @CsvSource({
        "3, 1, AUTHENTICATED, 3.00, 66.67, false",
        "5, 3, OPEN, 1.67, 40.00, true",
        "4, 4, OPEN, 1.00, 0.00, true",
        "11, 7, OPEN, 1.57, 36.36, true",
        "20000, 1, AUTHENTICATED, 20000.00, 100.00, false"
    })
    void roundsHalfUpToTwoDigitsAndCountsEveryNonFirstSubmissionAsRepeat(long completed, long respondents,
            AccessMode mode, String average, String repeats, boolean estimated) {
        assertThat(Reach.of(completed, respondents, mode))
                .isEqualTo(new Reach(respondents, new BigDecimal(average), new BigDecimal(repeats), estimated));
    }

    @Test
    void emptySampleHasNoAverageAndNoRepeatShare() {
        assertThat(Reach.of(0, 0, AccessMode.AUTHENTICATED)).isEqualTo(new Reach(0, null, null, false));
    }
}
