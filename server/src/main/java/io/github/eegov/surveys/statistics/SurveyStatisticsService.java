package io.github.eegov.surveys.statistics;

import io.github.eegov.surveys.statistics.SurveyResults.ChoiceResult;
import io.github.eegov.surveys.statistics.SurveyResults.PercentageBase;
import io.github.eegov.surveys.statistics.SurveyResults.QuestionResult;
import io.github.eegov.surveys.statistics.SurveyResults.TextResult;
import io.github.eegov.surveys.survey.AccessMode;
import io.github.eegov.surveys.survey.QuestionType;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class SurveyStatisticsService {

    private final JdbcTemplate jdbc;

    public SurveyStatisticsService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Optional<SurveyResults> get(long authenticatedUserId, long surveyId) {
        return jdbc.query("""
                select s.title, s.access_mode, count(p.id) as completed,
                       count(distinct p.respondent_key) as respondents
                from survey s
                left join submission p on p.survey_id = s.id and not p.is_test
                where s.id = ? and s.author_id = ?
                group by s.id
                """, (rs, row) -> new Header(rs.getString("title"), rs.getLong("completed"),
                        SurveyResults.Reach.of(rs.getLong("completed"), rs.getLong("respondents"),
                                AccessMode.valueOf(rs.getString("access_mode")))),
                surveyId, authenticatedUserId)
                .stream().findFirst()
                .map(header -> new SurveyResults(header.title(), header.completed(), header.reach(),
                        questions(surveyId, header.completed())));
    }

    private List<QuestionResult> questions(long surveyId, long completed) {
        Map<Long, Question> questions = new LinkedHashMap<>();
        jdbc.query("""
                with votes as (
                    select a.option_id, count(*) as amount
                    from submission p join answer a on a.submission_id = p.id
                    where p.survey_id = ? and not p.is_test and a.option_id is not null
                    group by a.option_id
                )
                select q.id, q.text, q.type, q.allow_other, o.id as option_id, o.text as label,
                       coalesce(v.amount, 0) as amount
                from question q
                left join answer_option o on o.question_id = q.id
                left join votes v on v.option_id = o.id
                where q.survey_id = ?
                order by q.position, q.id, o.position, o.id
                """, rs -> {
                    long id = rs.getLong("id");
                    if (!questions.containsKey(id)) {
                        questions.put(id, new Question(id, rs.getString("text"),
                                QuestionType.valueOf(rs.getString("type")), rs.getBoolean("allow_other"),
                                new Distribution()));
                    }
                    String label = rs.getString("label");
                    if (label != null) {
                        questions.get(id).distribution().addOption(
                                rs.getLong("option_id"), label, rs.getLong("amount"));
                    }
                }, surveyId, surveyId);
        Map<Long, List<String>> text = textAnswers(surveyId);
        return questions.values().stream()
                .map(q -> q.result(completed, text.getOrDefault(q.id(), List.of())))
                .toList();
    }

    private Map<Long, List<String>> textAnswers(long surveyId) {
        Map<Long, List<String>> text = new HashMap<>();
        jdbc.query("""
                select a.question_id, a.text_value
                from submission p
                join answer a on a.submission_id = p.id
                join question q on q.id = a.question_id and q.survey_id = p.survey_id
                where p.survey_id = ? and not p.is_test and a.option_id is null
                order by p.submitted_at, p.id, a.id
                """, rs -> {
                    text.computeIfAbsent(rs.getLong("question_id"), id -> new ArrayList<>())
                            .add(rs.getString("text_value"));
                }, surveyId);
        return text;
    }

    private record Header(String title, long completed, SurveyResults.Reach reach) {
    }

    private record Question(long id, String text, QuestionType type, boolean allowOther, Distribution distribution) {

        QuestionResult result(long completed, List<String> answers) {
            if (type == QuestionType.TEXT) {
                return new TextResult(id, text, type, List.copyOf(answers));
            }
            if (allowOther) {
                distribution.addOther(answers.size());
            }
            boolean single = type == QuestionType.SINGLE_CHOICE;
            if (single) {
                distribution.includeSkipped(completed);
            }
            return new ChoiceResult(id, text, type, single ? PercentageBase.SUBMISSIONS : PercentageBase.ANSWERS,
                    distribution.rows(), List.copyOf(answers));
        }
    }
}
