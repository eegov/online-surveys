package io.github.eegov.surveys.survey;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Регрессионные тесты конкурентного изменения и удаления черновика одновременно с публикацией
 * на настоящем PostgreSQL с наблюдаемым ожиданием блокировки через {@code pg_blocking_pids}.
 */
@Testcontainers
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
class SurveyDraftConcurrencyIT {

    private static final int TIMEOUT_SECONDS = 15;
    private static final long POLL_INTERVAL_MILLIS = 20L;
    private static final long MISSING_ID_OFFSET = 1000L;
    private static final String CONCURRENT_PUBLIC_ID = "concurrentPublicId_0123456789";

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @Autowired
    private SurveyDraftService drafts;

    @Autowired
    private UserRepository users;

    @Autowired
    private SurveyRepository surveys;

    @Autowired
    private QuestionRepository questions;

    @Autowired
    private AnswerOptionRepository options;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private PlatformTransactionManager transactionManager;

    private Long alice;
    private Long bob;

    @BeforeEach
    void createAuthors() {
        jdbcTemplate.update("delete from users");
        alice = users.save(new User("alice@example.com", "hash")).getId();
        bob = users.save(new User("bob@example.com", "hash")).getId();
    }

    @Test
    void updateWaitingOnConcurrentPublishChangesTextWithoutOverwritingPublication() throws Exception {
        Long id = drafts.create(alice, "Исходное название", "Исходное описание").id();
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holderPid = new AtomicInteger();

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> publisher = pool.submit(() -> inTransaction(() -> {
                holderPid.set(currentBackendPid());
                jdbcTemplate.update("update survey set status = 'PUBLISHED', access_mode = 'AUTHENTICATED',"
                        + " attempt_limit = 2, public_id = ? where id = ?", CONCURRENT_PUBLIC_ID, id);
                locked.countDown();
                awaitLatch(release);
            }));

            awaitLatch(locked);
            Future<SurveyDraft> updater = pool.submit(
                    () -> drafts.update(alice, id, "Перезаписанное", "Новое описание"));
            awaitBlockedBy(holderPid.get());
            release.countDown();

            publisher.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            assertThat(updater.get(TIMEOUT_SECONDS, TimeUnit.SECONDS).title()).isEqualTo("Перезаписанное");
        } finally {
            release.countDown();
            pool.shutdownNow();
        }

        // Обновление ждало блокировку и перечитало строку: публикация не откатилась устаревшим состоянием.
        Map<String, Object> row = jdbcTemplate.queryForMap(
                "select status, access_mode, attempt_limit, public_id, title, description from survey where id = ?",
                id);
        assertThat(row)
                .containsEntry("status", "PUBLISHED")
                .containsEntry("access_mode", "AUTHENTICATED")
                .containsEntry("attempt_limit", 2)
                .containsEntry("public_id", CONCURRENT_PUBLIC_ID)
                .containsEntry("title", "Перезаписанное")
                .containsEntry("description", "Новое описание");
    }

    @Test
    void deleteWaitingOnConcurrentPublishIsRejectedWithoutDeletingSurvey() throws Exception {
        Long id = draftWithQuestion(alice, "Опрос с вопросом", "Описание");
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holderPid = new AtomicInteger();

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> publisher = pool.submit(() -> inTransaction(() -> {
                holderPid.set(currentBackendPid());
                jdbcTemplate.update("update survey set status = 'PUBLISHED' where id = ?", id);
                locked.countDown();
                awaitLatch(release);
            }));

            awaitLatch(locked);
            Future<?> deleter = pool.submit(() -> drafts.delete(alice, id));
            awaitBlockedBy(holderPid.get());
            release.countDown();

            publisher.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            assertThatThrownBy(() -> deleter.get(TIMEOUT_SECONDS, TimeUnit.SECONDS))
                    .hasCauseInstanceOf(SurveyNotDraftException.class);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }

        Map<String, Object> row = jdbcTemplate.queryForMap(
                "select status, title, description from survey where id = ?", id);
        assertThat(row)
                .containsEntry("status", "PUBLISHED")
                .containsEntry("title", "Опрос с вопросом")
                .containsEntry("description", "Описание");
        assertThat(count("select count(*) from question where survey_id = ?", id)).isOne();
        assertThat(count("select count(*) from answer_option")).isEqualTo(2);
    }

    @Test
    void deleteFirstMakesWaitingPublishSeeMissingSurvey() throws Exception {
        Long id = draftWithQuestion(alice, "Удаляемый первым", "Описание");
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holderPid = new AtomicInteger();

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> deleter = pool.submit(() -> inTransaction(() -> {
                holderPid.set(currentBackendPid());
                drafts.delete(alice, id);
                locked.countDown();
                awaitLatch(release);
            }));

            awaitLatch(locked);
            Future<List<Long>> waitingPublish = pool.submit(() -> new TransactionTemplate(transactionManager).execute(
                    tx -> jdbcTemplate.queryForList("select id from survey where id = ? for update", Long.class, id)));
            awaitBlockedBy(holderPid.get());
            release.countDown();

            deleter.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            assertThat(waitingPublish.get(TIMEOUT_SECONDS, TimeUnit.SECONDS)).isEmpty();
        } finally {
            release.countDown();
            pool.shutdownNow();
        }

        assertThat(count("select count(*) from survey where id = ?", id)).isZero();
        assertThat(count("select count(*) from question where survey_id = ?", id)).isZero();
        assertThat(count("select count(*) from answer_option")).isZero();
    }

    @Test
    void updateFirstCommitsChangesBeforeWaitingPublishLocksRow() throws Exception {
        Long id = drafts.create(alice, "Старое", "Старое описание").id();
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holderPid = new AtomicInteger();

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> updater = pool.submit(() -> inTransaction(() -> {
                holderPid.set(currentBackendPid());
                drafts.update(alice, id, "Обновлённое", "Новое описание");
                locked.countDown();
                awaitLatch(release);
            }));

            awaitLatch(locked);
            Future<Map<String, Object>> waitingPublish = pool.submit(
                    () -> new TransactionTemplate(transactionManager).execute(tx -> {
                        Map<String, Object> row = jdbcTemplate.queryForMap(
                                "select status, title, description from survey where id = ? for update", id);
                        assertThat(row.get("status")).isEqualTo("DRAFT");
                        jdbcTemplate.update("update survey set status = 'PUBLISHED' where id = ?", id);
                        return row;
                    }));
            awaitBlockedBy(holderPid.get());
            release.countDown();

            updater.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            assertThat(waitingPublish.get(TIMEOUT_SECONDS, TimeUnit.SECONDS))
                    .containsEntry("title", "Обновлённое")
                    .containsEntry("description", "Новое описание");
        } finally {
            release.countDown();
            pool.shutdownNow();
        }

        Map<String, Object> finalRow = jdbcTemplate.queryForMap(
                "select status, title, description from survey where id = ?", id);
        assertThat(finalRow)
                .containsEntry("status", "PUBLISHED")
                .containsEntry("title", "Обновлённое")
                .containsEntry("description", "Новое описание");
    }

    @Test
    void updateAndDeleteWaitingOnConcurrentDeleteReportNotFound() throws Exception {
        assertConcurrentDeleteProducesNotFound(id -> drafts.update(alice, id, "Правка", "Описание"));
        assertConcurrentDeleteProducesNotFound(id -> drafts.delete(alice, id));
    }

    @Test
    void foreignAuthorDoesNotBlockOnLockedDraftAndCannotChangeData() throws Exception {
        Long id = drafts.create(alice, "Черновик Алисы", "Секрет").id();
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);

        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<?> holder = pool.submit(() -> inTransaction(() -> {
                jdbcTemplate.queryForObject("select id from survey where id = ? for update", Long.class, id);
                locked.countDown();
                awaitLatch(release);
            }));

            awaitLatch(locked);
            assertThatThrownBy(() -> drafts.update(bob, id, "Чужое", null))
                    .isInstanceOf(SurveyNotFoundException.class);
            assertThatThrownBy(() -> drafts.delete(bob, id))
                    .isInstanceOf(SurveyNotFoundException.class);
            assertThatThrownBy(() -> drafts.update(bob, id + MISSING_ID_OFFSET, "Нет", null))
                    .isInstanceOf(SurveyNotFoundException.class);
            assertThatThrownBy(() -> drafts.delete(bob, id + MISSING_ID_OFFSET))
                    .isInstanceOf(SurveyNotFoundException.class);

            release.countDown();
            holder.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }

        SurveyDraft intact = drafts.get(alice, id);
        assertThat(intact.title()).isEqualTo("Черновик Алисы");
        assertThat(intact.description()).isEqualTo("Секрет");
    }

    private void assertConcurrentDeleteProducesNotFound(java.util.function.Consumer<Long> action) throws Exception {
        Long id = drafts.create(alice, "Удаляется параллельно", null).id();
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holderPid = new AtomicInteger();

        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> deleter = pool.submit(() -> inTransaction(() -> {
                holderPid.set(currentBackendPid());
                jdbcTemplate.update("delete from survey where id = ?", id);
                locked.countDown();
                awaitLatch(release);
            }));

            awaitLatch(locked);
            Future<?> contender = pool.submit(() -> action.accept(id));
            awaitBlockedBy(holderPid.get());
            release.countDown();

            deleter.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            assertThatThrownBy(() -> contender.get(TIMEOUT_SECONDS, TimeUnit.SECONDS))
                    .hasCauseInstanceOf(SurveyNotFoundException.class);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
    }

    private Long draftWithQuestion(Long author, String title, String description) {
        Long id = drafts.create(author, title, description).id();
        Question question = questions.save(
                new Question(surveys.getReferenceById(id), 1, QuestionType.SINGLE_CHOICE, "Вопрос"));
        options.save(new AnswerOption(question, 1, "Да"));
        options.saveAndFlush(new AnswerOption(question, 2, "Нет"));
        return id;
    }

    private int currentBackendPid() {
        return jdbcTemplate.queryForObject("select pg_backend_pid()", Integer.class);
    }

    private void awaitBlockedBy(int holderPid) {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS);
        while (System.nanoTime() < deadline) {
            Integer blocked = jdbcTemplate.queryForObject(
                    "select count(*) from pg_stat_activity where ? = any(pg_blocking_pids(pid))",
                    Integer.class, holderPid);
            if (blocked != null && blocked > 0) {
                return;
            }
            try {
                Thread.sleep(POLL_INTERVAL_MILLIS);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(interrupted);
            }
        }
        throw new AssertionError("Вторая транзакция не перешла в наблюдаемое ожидание блокировки pid=" + holderPid);
    }

    private void inTransaction(Runnable action) {
        new TransactionTemplate(transactionManager).executeWithoutResult(tx -> action.run());
    }

    private void awaitLatch(CountDownLatch latch) {
        try {
            assertThat(latch.await(TIMEOUT_SECONDS, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }

    private long count(String sql, Object... args) {
        return jdbcTemplate.queryForObject(sql, Long.class, args);
    }
}
