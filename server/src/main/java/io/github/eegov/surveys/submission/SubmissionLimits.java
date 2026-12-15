package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.survey.Survey;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Лимит прохождений опроса одним респондентом (ЛР1: 1, N или без ограничения).
 *
 * <p>Считаются сохранённые нетестовые прохождения опроса с тем же {@code respondent_key}. Ключ вычисляет
 * идентификация респондента на сервере (ONL-32): в открытом режиме это метка браузера, в режиме «только для
 * авторизованных» аккаунт. Тестовое прохождение автора лимит не расходует и не проверяется.
 *
 * <p>Проверка работает только внутри транзакции вызывающего. Чтобы два одновременных запроса одного респондента
 * не прошли оба при последнем свободном прохождении, вызывающий держит блокировку строки опроса
 * ({@code PESSIMISTIC_WRITE}) от проверки до вставки прохождения.
 */
@Component
class SubmissionLimits {

    private final JdbcTemplate jdbc;

    SubmissionLimits(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Отклоняет новое прохождение сверх лимита.
     *
     * @param survey        опрос, строка которого заблокирована в текущей транзакции
     * @param respondentKey ключ респондента, вычисленный сервером
     * @param test          тестовое прохождение автора
     * @throws AttemptLimitExceededException если нетестовых прохождений уже не меньше лимита
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void requireWithinLimit(Survey survey, String respondentKey, boolean test) {
        Integer limit = survey.getAttemptLimit();
        if (test || limit == null) {
            return;
        }
        Long used = jdbc.queryForObject("""
                select count(*) from submission where survey_id = ? and respondent_key = ? and not is_test
                """, Long.class, survey.getId(), respondentKey);
        if (used >= limit) {
            throw new AttemptLimitExceededException();
        }
    }
}
