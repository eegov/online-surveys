package io.github.eegov.surveys.survey;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Проверка миграций V2 и V3 поверх данных схемы V1 на PostgreSQL. Проверяем сохранность аккаунта,
 * заполнение {@code public_id} для уже опубликованных и закрытых опросов, сохранение {@code NULL}
 * у черновиков, уникальный индекс и ограничения целостности.
 */
@Testcontainers
class SurveyPublicationMigrationIT {

    private static final String VALID_PUBLIC_ID = "AbCdEfGh1234567890_-ab";
    private static final int THIRD_PARAM = 3;

    @Container
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @Test
    void migrationPreservesLegacyAccountAndBackfillsPublishedAndClosedSurveys() throws Exception {
        Flyway.configure()
                .dataSource(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())
                .locations("classpath:db/migration")
                .target("1")
                .load()
                .migrate();

        long authorId;
        long draftId;
        long publishedId;
        long closedId;
        try (Connection connection = openConnection()) {
            authorId = insertUser(connection, "legacy@example.com");
            draftId = insertLegacySurvey(connection, authorId, "Черновик", "DRAFT");
            publishedId = insertLegacySurvey(connection, authorId, "Опубликованный", "PUBLISHED");
            closedId = insertLegacySurvey(connection, authorId, "Закрытый", "CLOSED");
        }

        Flyway.configure()
                .dataSource(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();

        try (Connection connection = openConnection()) {
            try (PreparedStatement user = connection.prepareStatement(
                    "select login, password_hash from users where id = ?")) {
                user.setLong(1, authorId);
                try (ResultSet row = user.executeQuery()) {
                    assertThat(row.next()).isTrue();
                    assertThat(row.getString("login")).isEqualTo("legacy@example.com");
                    assertThat(row.getString("password_hash")).isEqualTo("hash");
                }
            }
            assertThat(querySingleString(connection,
                    "select indexdef from pg_indexes where indexname = 'uk_users_login'"))
                    .contains("UNIQUE INDEX").contains("lower(").contains("login");
            assertThat(querySingleString(connection,
                    "select conname from pg_constraint where conrelid = 'users'::regclass "
                            + "and conname = 'users_login_not_null' and contype = 'n'"))
                    .isEqualTo("users_login_not_null");
            String draftPublicId = selectPublicId(connection, draftId);
            String publishedPublicId = selectPublicId(connection, publishedId);
            String closedPublicId = selectPublicId(connection, closedId);

            assertThat(draftPublicId).isNull();
            assertThat(SurveyPublicationService.isValidPublicIdFormat(publishedPublicId)).isTrue();
            assertThat(SurveyPublicationService.isValidPublicIdFormat(closedPublicId)).isTrue();
            assertThat(publishedPublicId)
                    .isNotEqualTo(closedPublicId)
                    .isNotEqualTo(String.valueOf(publishedId));
            assertThat(closedPublicId).isNotEqualTo(String.valueOf(closedId));

            assertUniqueIndexAndConstraints(connection, authorId);
        }
    }

    private void assertUniqueIndexAndConstraints(Connection connection, long authorId) throws SQLException {
        String indexDef = querySingleString(connection,
                "select indexdef from pg_indexes where indexname = 'uk_survey_public_id'");
        assertThat(indexDef).contains("UNIQUE INDEX").contains("ON public.survey").contains("(public_id)");

        // Несколько черновиков с public_id = NULL допустимы одновременно.
        insertSurveyWithPublicId(connection, authorId, "DRAFT", null);
        insertSurveyWithPublicId(connection, authorId, "DRAFT", null);

        // Дубликат ненулевого public_id запрещён уникальным индексом.
        insertSurveyWithPublicId(connection, authorId, "PUBLISHED", VALID_PUBLIC_ID);
        assertThatThrownBy(() -> insertSurveyWithPublicId(connection, authorId, "CLOSED", VALID_PUBLIC_ID))
                .isInstanceOf(SQLException.class);

        // У черновика не может быть публичного идентификатора.
        assertThatThrownBy(() -> insertSurveyWithPublicId(connection, authorId, "DRAFT", "AnotherValidPublicId12"))
                .isInstanceOf(SQLException.class);

        // Пустой, короткий или небезопасный для URL public_id отклоняется ограничением формата.
        assertThatThrownBy(() -> insertSurveyWithPublicId(connection, authorId, "PUBLISHED", ""))
                .isInstanceOf(SQLException.class);
        assertThatThrownBy(() -> insertSurveyWithPublicId(connection, authorId, "PUBLISHED", "short"))
                .isInstanceOf(SQLException.class);
        assertThatThrownBy(() -> insertSurveyWithPublicId(connection, authorId, "PUBLISHED", "invalid/char/public_id"))
                .isInstanceOf(SQLException.class);
    }

    private Connection openConnection() throws SQLException {
        return DriverManager.getConnection(postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
    }

    // Здесь ещё действует V1. Имя столбца меняется при последующей миграции V3.
    private long insertUser(Connection connection, String login) throws SQLException {
        try (PreparedStatement stmt = connection.prepareStatement(
                "insert into users (email, password_hash) values (?, 'hash') returning id")) {
            stmt.setString(1, login);
            try (ResultSet rs = stmt.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    private long insertLegacySurvey(Connection connection, long authorId, String title, String status)
            throws SQLException {
        try (PreparedStatement stmt = connection.prepareStatement(
                "insert into survey (author_id, title, status) values (?, ?, ?) returning id")) {
            stmt.setLong(1, authorId);
            stmt.setString(2, title);
            stmt.setString(THIRD_PARAM, status);
            try (ResultSet rs = stmt.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    private void insertSurveyWithPublicId(Connection connection, long authorId, String status, String publicId)
            throws SQLException {
        try (PreparedStatement stmt = connection.prepareStatement(
                "insert into survey (author_id, title, status, public_id) values (?, 'Опрос', ?, ?)")) {
            stmt.setLong(1, authorId);
            stmt.setString(2, status);
            stmt.setString(THIRD_PARAM, publicId);
            stmt.executeUpdate();
        }
    }

    private String selectPublicId(Connection connection, long surveyId) throws SQLException {
        try (PreparedStatement stmt = connection.prepareStatement("select public_id from survey where id = ?")) {
            stmt.setLong(1, surveyId);
            try (ResultSet rs = stmt.executeQuery()) {
                rs.next();
                return rs.getString(1);
            }
        }
    }

    private String querySingleString(Connection connection, String sql) throws SQLException {
        try (PreparedStatement stmt = connection.prepareStatement(sql);
             ResultSet rs = stmt.executeQuery()) {
            rs.next();
            return rs.getString(1);
        }
    }
}
