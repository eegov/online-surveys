package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.submission.SubmissionAttempts.OpenedForm;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class SubmissionAttemptsTest {

    @Test
    void exposesTestFlagOnlyForTestAttempts() {
        JsonMapper mapper = JsonMapper.builder().build();
        ResponseSurvey form = new ResponseSurvey(1L, "Опрос", null, List.of());
        JsonNode regular = mapper.valueToTree(new OpenedForm("key", form, false));
        JsonNode test = mapper.valueToTree(new OpenedForm("key", form, true));

        assertThat(regular.propertyNames()).containsExactlyInAnyOrder("key", "form");
        assertThat(test.get("test").asBoolean()).isTrue();
    }
}
