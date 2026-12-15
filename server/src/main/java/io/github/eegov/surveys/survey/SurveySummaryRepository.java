package io.github.eegov.surveys.survey;

import java.util.List;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;
import org.springframework.data.repository.query.Param;

/**
 * Чтение списка опросов автора одним запросом вместе с числом прохождений.
 */
public interface SurveySummaryRepository extends Repository<Survey, Long> {

    /**
     * Опросы автора: сначала новые, при одинаковом времени создания сначала больший id. Тестовые прохождения
     * не считаются, опрос без прохождений входит в список с нулём.
     */
    @Query("""
            select new io.github.eegov.surveys.survey.SurveySummary(s.id, s.title, s.status,
                (select count(sub) from io.github.eegov.surveys.submission.Submission sub
                 where sub.survey = s and sub.test = false))
            from Survey s
            where s.author.id = :authorId
            order by s.createdAt desc, s.id desc
            """)
    List<SurveySummary> findByAuthor(@Param("authorId") Long authorId);
}
