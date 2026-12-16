package io.github.eegov.surveys.statistics;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.eegov.surveys.statistics.SurveyResults.ChoiceResult;
import io.github.eegov.surveys.statistics.SurveyResults.DistributionRow;
import io.github.eegov.surveys.statistics.SurveyResults.PercentageBase;
import io.github.eegov.surveys.statistics.SurveyResults.RowKind;
import io.github.eegov.surveys.statistics.SurveyResults.TextResult;
import io.github.eegov.surveys.survey.QuestionType;
import java.math.BigDecimal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@Transactional
class SurveyStatisticsServiceIT {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    private static final long TEA = 6;
    private static final long COFFEE = 5;
    private static final long RICE = 7;
    private static final long SALAD = 8;
    private static final long OWNER = 1;
    private static final long STRANGER = 2;
    private static final long SURVEY = 10;
    private static final long MISSING = 99;
    private static final long COMPLETED = 3;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private SurveyStatisticsService service;

    @BeforeEach
    void prepareSurvey() {
        jdbc.update("""
                insert into users(id, login, password_hash) values
                (1, 'author@example.com', 'hash'), (2, 'stranger@example.com', 'hash')
                """);
        jdbc.update("insert into survey(id, author_id, title) values (10, 1, 'Ужин'), (20, 2, 'Завтрак')");
        jdbc.update("""
                insert into question(id, survey_id, position, type, text, allow_other) values
                (3, 10, 1, 'SINGLE_CHOICE', 'Напиток', true),
                (2, 10, 2, 'MULTIPLE_CHOICE', 'Блюда', true),
                (1, 10, 3, 'TEXT', 'Комментарий', false),
                (4, 20, 1, 'TEXT', 'Чужой вопрос', false)
                """);
        jdbc.update("""
                insert into answer_option(id, question_id, position, text) values
                (6, 3, 1, 'Чай'), (5, 3, 2, 'Кофе'), (7, 2, 1, 'Рис'), (8, 2, 2, 'Салат')
                """);
        jdbc.update("""
                insert into submission(id, survey_id, respondent_key, is_test) values
                (90, 10, 'test', true), (91, 20, 'foreign', false)
                """);
        jdbc.update("""
                insert into answer(submission_id, question_id, option_id, text_value) values
                (90, 3, 5, null), (90, 2, null, 'Тест'), (90, 1, null, 'Тест'),
                (91, 4, null, 'Чужой'), (91, 1, null, 'Ошибка связи'), (91, 3, 5, null)
                """);
    }

    @Test
    void foreignAndMissingSurveysAreIndistinguishable() {
        assertThat(service.get(STRANGER, SURVEY)).isEmpty();
        assertThat(service.get(OWNER, MISSING)).isEmpty();
    }

    @Test
    void testSubmissionsDoNotAffectCountsOrText() {
        SurveyResults results = service.get(OWNER, SURVEY).orElseThrow();
        assertThat(results.completedCount()).isZero();
        assertThat(results.reach()).isEqualTo(new SurveyResults.Reach(0, null, null, true));
        ChoiceResult single = (ChoiceResult) results.questions().getFirst();
        assertThat(single.distribution()).containsExactly(
                row(RowKind.OPTION, TEA, "Чай", 0, "0.00"),
                row(RowKind.OPTION, COFFEE, "Кофе", 0, "0.00"),
                row(RowKind.OTHER, null, "Другое", 0, "0.00"));
        assertThat(((ChoiceResult) results.questions().get(1)).otherAnswers()).isEmpty();
        assertThat(((TextResult) results.questions().getLast()).answers()).isEmpty();
    }

    @Test
    void includesSkippedSingleChoiceAndDividesMultipleChoiceBySelections() {
        jdbc.update("""
                insert into submission(id, survey_id, respondent_key) values
                (11, 10, 'repeat'), (12, 10, 'repeat'), (13, 10, 'skip')
                """);
        jdbc.update("""
                insert into answer(submission_id, question_id, option_id, text_value) values
                (11, 3, 6, null), (12, 3, null, 'Вода'),
                (11, 2, 7, null), (11, 2, 8, null), (12, 2, 8, null), (12, 2, null, 'Суп'),
                (11, 1, null, 'Да'), (12, 1, null, 'Да'), (13, 1, null, 'Нет')
                """);
        SurveyResults results = service.get(OWNER, SURVEY).orElseThrow();
        assertThat(results.title()).isEqualTo("Ужин");
        assertThat(results.completedCount()).isEqualTo(COMPLETED);
        assertThat(results.reach()).isEqualTo(
                new SurveyResults.Reach(2, new BigDecimal("1.50"), new BigDecimal("33.33"), true));
        jdbc.update("update survey set access_mode = 'AUTHENTICATED' where id = 10");
        assertThat(service.get(OWNER, SURVEY).orElseThrow().reach().respondentsEstimated()).isFalse();
        assertThat(results.questions()).extracting(SurveyResults.QuestionResult::text)
                .containsExactly("Напиток", "Блюда", "Комментарий");
        ChoiceResult single = (ChoiceResult) results.questions().getFirst();
        assertThat(single.type()).isEqualTo(QuestionType.SINGLE_CHOICE);
        assertThat(single.percentageBase()).isEqualTo(PercentageBase.SUBMISSIONS);
        assertThat(single.distribution()).containsExactly(
                row(RowKind.OPTION, TEA, "Чай", 1, "33.34"),
                row(RowKind.OPTION, COFFEE, "Кофе", 0, "0.00"),
                row(RowKind.OTHER, null, "Другое", 1, "33.33"),
                row(RowKind.SKIPPED, null, "Без ответа", 1, "33.33"));
        assertThat(single.otherAnswers()).containsExactly("Вода");
        ChoiceResult multi = (ChoiceResult) results.questions().get(1);
        assertThat(multi.type()).isEqualTo(QuestionType.MULTIPLE_CHOICE);
        assertThat(multi.percentageBase()).isEqualTo(PercentageBase.ANSWERS);
        assertThat(multi.distribution()).containsExactly(
                row(RowKind.OPTION, RICE, "Рис", 1, "25.00"),
                row(RowKind.OPTION, SALAD, "Салат", 2, "50.00"),
                row(RowKind.OTHER, null, "Другое", 1, "25.00"));
        assertThat(multi.otherAnswers()).containsExactly("Суп");
        assertThat(((TextResult) results.questions().getLast()).answers()).containsExactly("Да", "Да", "Нет");
    }

    @Test
    void distinguishesAuthorOptionsFromOtherAndSkipped() {
        jdbc.update("update answer_option set text = 'Без ответа' where id = 6");
        jdbc.update("update answer_option set text = 'Другое' where id = 5");
        jdbc.update("""
                insert into submission(id, survey_id, respondent_key) values
                (11, 10, 'first'), (12, 10, 'second'), (13, 10, 'third'), (14, 10, 'skip')
                """);
        jdbc.update("""
                insert into answer(submission_id, question_id, option_id, text_value) values
                (11, 3, 6, null), (12, 3, 5, null), (13, 3, null, 'Вода')
                """);
        ChoiceResult single = (ChoiceResult) service.get(OWNER, SURVEY).orElseThrow().questions().getFirst();
        assertThat(single.distribution()).containsExactly(
                row(RowKind.OPTION, TEA, "Без ответа", 1, "25.00"),
                row(RowKind.OPTION, COFFEE, "Другое", 1, "25.00"),
                row(RowKind.OTHER, null, "Другое (свой ответ)", 1, "25.00"),
                row(RowKind.SKIPPED, null, "Без ответа (пропуск)", 1, "25.00"));
        assertThat(single.otherAnswers()).containsExactly("Вода");
    }

    @Test
    void avoidsReusingAnAuthorLabelEvenWhenTheFirstClarificationIsTaken() {
        jdbc.update("update answer_option set text = 'другое' where id = 6");
        jdbc.update("update answer_option set text = 'Другое (свой ответ)' where id = 5");
        ChoiceResult single = (ChoiceResult) service.get(OWNER, SURVEY).orElseThrow().questions().getFirst();
        assertThat(single.distribution()).extracting(DistributionRow::text)
                .containsExactly("другое", "Другое (свой ответ)", "Другое (свой ответ 2)");
    }

    private DistributionRow row(RowKind kind, Long optionId, String label, long count, String percentage) {
        return new DistributionRow(label, count, new BigDecimal(percentage), kind, optionId);
    }
}
