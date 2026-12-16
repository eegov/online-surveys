package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

class ResponseAnswerTest {

    private static final int EMOJI_AT_LIMIT = 2000;

    @Test
    void textLimitMatchesTextareaUtf16Length() {
        String boundary = "😀".repeat(EMOJI_AT_LIMIT);
        assertThat(new ResponseAnswer(1L, null, boundary).textValue()).isEqualTo(boundary);
        assertThatThrownBy(() -> new ResponseAnswer(1L, null, boundary + "а"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
