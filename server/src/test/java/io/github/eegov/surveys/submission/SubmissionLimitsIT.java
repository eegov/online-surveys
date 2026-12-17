package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.survey.Survey;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.IllegalTransactionStateException;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class SubmissionLimitsIT {

    private static final String BROWSER = "browser:first";
    private static final String OTHER_BROWSER = "browser:second";
    private static final int LIMIT = 2;
    private static final int UNLIMITED_PASSES = 5;
    private static final Duration WAIT = Duration.ofSeconds(10);
    private static final Duration POLL = Duration.ofMillis(50);

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @Autowired
    private SubmissionLimits limits;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private TransactionTemplate transactions;

    @Autowired
    private EntityManager entities;

    private long author;

    @BeforeEach
    void prepareAuthor() {
        jdbc.update("delete from users");
        author = jdbc.queryForObject("insert into users (login, password_hash) values ('author@example.com', 'x')"
                + " returning id", Long.class);
    }

    @Test
    void allowsExactlyLimitAttemptsAndRejectsNextOne() {
        long survey = survey(LIMIT);
        for (int used = 0; used < LIMIT; used++) {
            assertThatCode(() -> check(survey, BROWSER, false)).doesNotThrowAnyException();
            submission(survey, BROWSER, false);
        }

        assertThatThrownBy(() -> check(survey, BROWSER, false))
                .isInstanceOf(AttemptLimitExceededException.class)
                .hasMessage("Лимит прохождений исчерпан");
    }

    @Test
    void limitOfOneRejectsSecondAttemptOfSameRespondentOnly() {
        long survey = survey(1);
        long otherSurvey = survey(1);
        submission(survey, "user:7", false);

        assertThatThrownBy(() -> check(survey, "user:7", false)).isInstanceOf(AttemptLimitExceededException.class);
        assertThatCode(() -> check(survey, "user:8", false)).doesNotThrowAnyException();
        assertThatCode(() -> check(otherSurvey, "user:7", false)).doesNotThrowAnyException();
    }

    @Test
    void unlimitedSurveyNeverRejects() {
        long survey = survey(null);
        for (int i = 0; i < UNLIMITED_PASSES; i++) {
            submission(survey, BROWSER, false);
        }

        assertThatCode(() -> check(survey, BROWSER, false)).doesNotThrowAnyException();
    }

    @Test
    void testAttemptsNeitherConsumeNorObeyLimit() {
        long survey = survey(1);
        submission(survey, "test:1", true);
        submission(survey, BROWSER, true);

        assertThatCode(() -> check(survey, BROWSER, false)).doesNotThrowAnyException();
        submission(survey, BROWSER, false);
        assertThatThrownBy(() -> check(survey, BROWSER, false)).isInstanceOf(AttemptLimitExceededException.class);
        assertThatCode(() -> check(survey, BROWSER, true)).doesNotThrowAnyException();
        assertThatCode(() -> check(survey, OTHER_BROWSER, false)).doesNotThrowAnyException();
    }

    @Test
    void refusesToCountOutsideCallerTransaction() {
        Survey survey = transactions.execute(status -> entities.find(Survey.class, survey(1)));

        assertThatThrownBy(() -> limits.requireWithinLimit(survey, BROWSER, false))
                .isInstanceOf(IllegalTransactionStateException.class);
    }

    @Test
    void surveyLockSerializesConcurrentLastAttempt() throws Exception {
        long survey = survey(1);
        CountDownLatch firstInserted = new CountDownLatch(1);
        CountDownLatch releaseFirst = new CountDownLatch(1);

        CompletableFuture<Void> first = CompletableFuture.runAsync(() -> transactions.executeWithoutResult(status -> {
            lockedCheckAndInsert(survey);
            firstInserted.countDown();
            await(releaseFirst);
        }));
        await(firstInserted);
        CompletableFuture<Void> second = CompletableFuture.runAsync(() -> transactions.executeWithoutResult(
                status -> lockedCheckAndInsert(survey)));
        waitUntilBlockedOnLock();
        releaseFirst.countDown();

        first.get(WAIT.toSeconds(), TimeUnit.SECONDS);
        assertThatThrownBy(() -> second.get(WAIT.toSeconds(), TimeUnit.SECONDS))
                .hasCauseInstanceOf(AttemptLimitExceededException.class);
        assertThat(jdbc.queryForObject("select count(*) from submission where survey_id = ?", Integer.class, survey))
                .isOne();
    }

    private void lockedCheckAndInsert(long surveyId) {
        Survey survey = entities.find(Survey.class, surveyId, LockModeType.PESSIMISTIC_WRITE);
        limits.requireWithinLimit(survey, BROWSER, false);
        submission(surveyId, BROWSER, false);
    }

    private void waitUntilBlockedOnLock() throws InterruptedException {
        long deadline = System.nanoTime() + WAIT.toNanos();
        while (jdbc.queryForObject("select count(*) from pg_stat_activity where wait_event_type = 'Lock'",
                Integer.class) == 0) {
            assertThat(System.nanoTime()).as("второй запрос ждёт блокировку опроса").isLessThan(deadline);
            Thread.sleep(POLL);
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(WAIT.toSeconds(), TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    private void check(long surveyId, String key, boolean test) {
        transactions.executeWithoutResult(status ->
                limits.requireWithinLimit(entities.find(Survey.class, surveyId), key, test));
    }

    private long survey(Integer limit) {
        return jdbc.queryForObject("insert into survey (author_id, title, status, attempt_limit)"
                + " values (?, 'Опрос', 'PUBLISHED', ?) returning id", Long.class, author, limit);
    }

    private void submission(long survey, String key, boolean test) {
        jdbc.update("insert into submission (survey_id, respondent_key, is_test) values (?, ?, ?)", survey, key, test);
    }
}
