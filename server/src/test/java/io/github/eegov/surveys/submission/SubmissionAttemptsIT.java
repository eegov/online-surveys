package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.submission.SubmissionAccess.Respondent;
import io.github.eegov.surveys.submission.SubmissionAttempts.OpenedForm;
import io.github.eegov.surveys.survey.Survey;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Формы в сессии поверх {@link SubmissionService} с настоящей PostgreSQL: ключи вкладок, привязка к сессии и опросу,
 * срок и объём хранения, смена респондента, повтор после потери подтверждения и параллельные запросы.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class SubmissionAttemptsIT {

    private static final int TIMEOUT_SECONDS = 10;
    private static final int PARALLEL = 8;
    private static final Instant START = Instant.parse("2026-12-15T09:00:00Z");

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @Autowired
    private SubmissionService service;

    @Autowired
    private JdbcTemplate jdbc;

    private final MutableClock clock = new MutableClock();
    private final TestAccess guest = new TestAccess(new Respondent("browser", null));
    private SubmissionAttempts attempts;
    private SessionAttempts session;
    private long survey;
    private long question;
    private long yes;
    private long no;

    @BeforeEach
    void prepareForm() {
        attempts = new SubmissionAttempts(service, clock);
        session = new SessionAttempts();
        long author = insert("insert into users (email, password_hash) values (?, 'hash')",
                UUID.randomUUID() + "@test");
        survey = insert("insert into survey (author_id, title, status) values (?, 'Опрос', 'PUBLISHED')", author);
        question = insert("""
                insert into question (survey_id, position, type, text, required)
                values (?, 1, 'SINGLE_CHOICE', 'Согласны?', true)
                """, survey);
        yes = insert("insert into answer_option (question_id, position, text) values (?, 1, 'Да')", question);
        no = insert("insert into answer_option (question_id, position, text) values (?, 2, 'Нет')", question);
    }

    @Test
    void eachTabGetsOwnOpaqueKeyAndEachKeySavesOneSubmission() {
        OpenedForm first = attempts.open(session, survey, guest);
        OpenedForm second = attempts.open(session, survey, guest);

        assertThat(first.key()).matches("[A-Za-z0-9_-]{22}").isNotEqualTo(second.key());
        assertThat(first.form().id()).isEqualTo(survey);
        assertThat(count()).isZero();
        attempts.submit(session, survey, first.key(), guest, answer(yes));
        attempts.submit(session, survey, second.key(), guest, answer(no));
        attempts.submit(session, survey, first.key(), guest, answer(yes));
        assertThat(count()).isEqualTo(2);
        assertThat(options()).containsExactlyInAnyOrder(yes, no);
    }

    @Test
    void keyWorksOnlyInItsSessionAndForItsSurvey() {
        OpenedForm form = attempts.open(session, survey, guest);
        long other = insert("insert into survey (author_id, title, status) select author_id, 'Другой', 'PUBLISHED'"
                + " from survey where id = ?", survey);

        assertThatThrownBy(() -> attempts.submit(new SessionAttempts(), survey, form.key(), guest, answer(yes)))
                .isInstanceOf(FormExpiredException.class);
        assertThatThrownBy(() -> attempts.submit(session, other, form.key(), guest, List.of()))
                .isInstanceOf(FormExpiredException.class);
        String tail = form.key().substring(1);
        List<String> garbage = new ArrayList<>(List.of("", " ", "short", form.key() + "A", tail + "+", tail + "=",
                " " + tail, form.key().toUpperCase()));
        garbage.add(null);
        for (String key : garbage) {
            if (!form.key().equals(key)) {
                assertThatThrownBy(() -> attempts.submit(session, survey, key, guest, answer(yes)))
                        .isInstanceOf(FormExpiredException.class);
            }
        }
        assertThat(count()).isZero();
        attempts.submit(session, survey, form.key(), guest, answer(yes));
        assertThat(count()).isOne();
    }

    @Test
    void openFormExpiresButAcceptedSubmissionIsConfirmedLonger() {
        OpenedForm sent = attempts.open(session, survey, guest);
        OpenedForm forgotten = attempts.open(session, survey, guest);
        clock.advance(SessionAttempts.FORM_TTL.minusSeconds(1));
        attempts.submit(session, survey, sent.key(), guest, answer(yes));

        clock.advance(Duration.ofSeconds(1));
        assertThatThrownBy(() -> attempts.submit(session, survey, forgotten.key(), guest, answer(yes)))
                .isInstanceOf(FormExpiredException.class);
        attempts.submit(session, survey, sent.key(), guest, answer(yes));
        assertThat(session.size()).isOne();

        clock.advance(SessionAttempts.CONFIRMATION_TTL);
        assertThatThrownBy(() -> attempts.submit(session, survey, sent.key(), guest, answer(yes)))
                .isInstanceOf(FormExpiredException.class);
        assertThat(session.size()).isZero();
        assertThat(count()).isOne();
    }

    @Test
    void newTabsEvictOldestOpenFormButKeepAcceptedSubmissions() {
        OpenedForm accepted = attempts.open(session, survey, guest);
        attempts.submit(session, survey, accepted.key(), guest, answer(yes));
        List<OpenedForm> open = new ArrayList<>();
        for (int i = 0; i <= SessionAttempts.MAX_OPEN; i++) {
            clock.advance(Duration.ofSeconds(1));
            open.add(attempts.open(session, survey, guest));
        }

        assertThat(session.size()).isEqualTo(SessionAttempts.MAX_OPEN + 1);
        assertThatThrownBy(() -> attempts.submit(session, survey, open.getFirst().key(), guest, answer(yes)))
                .isInstanceOf(FormExpiredException.class);
        attempts.submit(session, survey, accepted.key(), guest, answer(yes));
        attempts.submit(session, survey, open.get(1).key(), guest, answer(yes));
        assertThat(count()).isEqualTo(2);
    }

    @Test
    void acceptedSubmissionsAreBoundedToo() {
        List<OpenedForm> sent = new ArrayList<>();
        for (int i = 0; i <= SessionAttempts.MAX_ACCEPTED; i++) {
            clock.advance(Duration.ofSeconds(1));
            OpenedForm form = attempts.open(session, survey, guest);
            attempts.submit(session, survey, form.key(), guest, answer(yes));
            sent.add(form);
        }

        assertThat(session.size()).isEqualTo(SessionAttempts.MAX_ACCEPTED);
        assertThatThrownBy(() -> attempts.submit(session, survey, sent.getFirst().key(), guest, answer(yes)))
                .isInstanceOf(FormExpiredException.class);
        attempts.submit(session, survey, sent.getLast().key(), guest, answer(yes));
        assertThat(count()).isEqualTo(SessionAttempts.MAX_ACCEPTED + 1);
    }

    @Test
    void retryAfterLostConfirmationIsAcceptedAfterClosingAndChangedAnswersAreRejected() {
        OpenedForm form = attempts.open(session, survey, guest);
        attempts.submit(session, survey, form.key(), guest, answer(yes));
        jdbc.update("update survey set status = 'CLOSED' where id = ?", survey);
        guest.exhausted = true;

        attempts.submit(session, survey, form.key(), guest, answer(yes));
        assertThatThrownBy(() -> attempts.submit(session, survey, form.key(), guest, answer(no)))
                .isInstanceOf(AnswersAlreadySubmittedException.class);
        assertThatThrownBy(() -> attempts.submit(session, survey, form.key(), guest, List.of()))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> attempts.open(session, survey, guest))
                .isInstanceOf(SurveyUnavailableException.class).hasMessage(SurveyDenial.CLOSED.message());
        assertThat(count()).isOne();
        assertThat(options()).containsExactly(yes);
    }

    @Test
    void respondentChangeInTheSameSessionIsRejected() {
        OpenedForm form = attempts.open(session, survey, guest);
        TestAccess signedIn = new TestAccess(new Respondent("user:1", null));

        assertThatThrownBy(() -> attempts.submit(session, survey, form.key(), signedIn, answer(yes)))
                .isInstanceOf(SecurityException.class);
        assertThat(count()).isZero();
        attempts.submit(session, survey, form.key(), guest, answer(yes));
        assertThatThrownBy(() -> attempts.submit(session, survey, form.key(), signedIn, answer(yes)))
                .isInstanceOf(SecurityException.class);
        assertThat(count()).isOne();
    }

    @Test
    void parallelTabsGetDistinctKeysAndParallelRetriesOfOneKeySaveOnce() throws Exception {
        Set<String> keys = new HashSet<>(parallel(() -> attempts.open(session, survey, guest).key()));
        assertThat(keys).hasSize(PARALLEL);
        assertThat(session.size()).isEqualTo(PARALLEL);

        String key = keys.iterator().next();
        parallel(() -> {
            attempts.submit(session, survey, key, guest, answer(yes));
            return key;
        });
        assertThat(count()).isOne();
        assertThat(options()).containsExactly(yes);
    }

    private <T> List<T> parallel(Callable<T> task) throws Exception {
        CyclicBarrier start = new CyclicBarrier(PARALLEL);
        try (var executor = Executors.newFixedThreadPool(PARALLEL)) {
            List<Future<T>> futures = IntStream.range(0, PARALLEL).mapToObj(i -> executor.submit(() -> {
                start.await(TIMEOUT_SECONDS, TimeUnit.SECONDS);
                return task.call();
            })).toList();
            List<T> results = new ArrayList<>();
            for (Future<T> future : futures) {
                results.add(future.get(TIMEOUT_SECONDS, TimeUnit.SECONDS));
            }
            return results;
        }
    }

    private List<ResponseAnswer> answer(long option) {
        return List.of(new ResponseAnswer(question, option, null));
    }

    private int count() {
        return jdbc.queryForObject("select count(*) from submission where survey_id = ?", Integer.class, survey);
    }

    private List<Long> options() {
        return jdbc.queryForList("""
                select a.option_id from answer a join submission s on s.id = a.submission_id where s.survey_id = ?
                """, Long.class, survey);
    }

    private long insert(String sql, Object... parameters) {
        return jdbc.queryForObject(sql + " returning id", Long.class, parameters);
    }

    private static final class TestAccess implements SubmissionAccess {
        private final Respondent respondent;
        private volatile boolean exhausted;

        TestAccess(Respondent respondent) {
            this.respondent = respondent;
        }

        @Override
        public Respondent requireRespondent(Survey current) {
            return respondent;
        }

        @Override
        public void requireNewAttempt(Survey current, Respondent identified) {
            if (exhausted) {
                throw new IllegalStateException("Нет попыток");
            }
        }
    }

    private static final class MutableClock extends Clock {
        private volatile Instant now = START;

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
