package io.github.eegov.surveys.survey;

import io.github.eegov.surveys.user.User;
import io.github.eegov.surveys.user.UserRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.List;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Создание, чтение, изменение названия, описания и режима доступа и удаление черновика опроса его автором.
 *
 * <p>Идентификатор автора передаёт вызывающий слой, которому он известен достоверно (например, из сессии
 * вошедшего пользователя); сервис ему доверяет и сам вход не проверяет. Опрос другого автора не отличается
 * от несуществующего: {@link SurveyNotFoundException}. Опубликованные и закрытые опросы сервис не меняет:
 * {@link SurveyNotDraftException}.
 */
@Service
@Transactional
public class SurveyDraftService {

    /** Длина столбца {@code survey.title} в миграции V1. */
    public static final int TITLE_MAX_LENGTH = 200;

    private final SurveyRepository surveys;
    private final UserRepository users;
    private final EntityManager entityManager;

    public SurveyDraftService(SurveyRepository surveys, UserRepository users, EntityManager entityManager) {
        this.surveys = surveys;
        this.users = users;
        this.entityManager = entityManager;
    }

    public SurveyDraft create(Long authorId, String title, String description) {
        return create(authorId, title, description, null);
    }

    public SurveyDraft create(Long authorId, String title, String description, AccessMode accessMode) {
        User author = users.findById(authorId)
                .orElseThrow(() -> new IllegalArgumentException("Автор не найден: " + authorId));
        Survey survey = new Survey(author, validTitle(title));
        survey.setDescription(normalizedDescription(description));
        if (accessMode != null) {
            survey.setAccessMode(accessMode);
        }
        Survey saved = surveys.saveAndFlush(survey);
        // Время создания перечитывается из базы: PostgreSQL хранит его с точностью до микросекунд.
        entityManager.refresh(saved);
        return SurveyDraft.of(saved);
    }

    @Transactional(readOnly = true)
    public SurveyDraft get(Long authorId, Long surveyId) {
        return SurveyDraft.of(ownDraft(authorId, surveyId, LockModeType.NONE));
    }

    public SurveyDraft update(Long authorId, Long surveyId, String title, String description) {
        return update(authorId, surveyId, title, description, null);
    }

    public SurveyDraft update(Long authorId, Long surveyId, String title, String description, AccessMode accessMode) {
        Survey survey = ownDraft(authorId, surveyId, LockModeType.PESSIMISTIC_WRITE);
        survey.setTitle(validTitle(title));
        survey.setDescription(normalizedDescription(description));
        if (accessMode != null) {
            survey.setAccessMode(accessMode);
        }
        return SurveyDraft.of(surveys.saveAndFlush(survey));
    }

    /** Удаляет черновик; его вопросы и варианты ответов удаляет каскад базы данных. */
    public void delete(Long authorId, Long surveyId) {
        surveys.delete(ownDraft(authorId, surveyId, LockModeType.PESSIMISTIC_WRITE));
        surveys.flush();
    }

    /**
     * Загружает черновик владельца; для изменяющих операций берёт {@link LockModeType#PESSIMISTIC_WRITE}
     * и проверяет владельца и статус по актуальной зафиксированной строке до изменения или удаления.
     */
    private Survey ownDraft(Long authorId, Long surveyId, LockModeType lock) {
        List<Survey> found = entityManager.createQuery(
                        "select s from Survey s where s.id = :id and s.author.id = :authorId", Survey.class)
                .setParameter("id", surveyId)
                .setParameter("authorId", authorId)
                .setLockMode(lock)
                .getResultList();
        if (found.isEmpty()) {
            throw new SurveyNotFoundException(surveyId);
        }
        Survey survey = found.getFirst();
        if (survey.getStatus() != SurveyStatus.DRAFT) {
            throw new SurveyNotDraftException(surveyId, survey.getStatus());
        }
        return survey;
    }

    /**
     * Название без пробелов по краям, не пустое и не длиннее {@link #TITLE_MAX_LENGTH} символов.
     * Длина считается в символах Unicode, как её считает PostgreSQL для {@code varchar(200)}.
     */
    static String validTitle(String title) {
        if (title == null) {
            throw new InvalidSurveyException("Укажите название опроса");
        }
        int start = 0;
        int end = title.length();
        while (start < end && isTitleSpace(title.charAt(start))) {
            start++;
        }
        while (end > start && isTitleSpace(title.charAt(end - 1))) {
            end--;
        }
        String trimmed = title.substring(start, end);
        if (trimmed.isEmpty()) {
            throw new InvalidSurveyException("Укажите название опроса");
        }
        if (trimmed.codePointCount(0, trimmed.length()) > TITLE_MAX_LENGTH) {
            throw new InvalidSurveyException(
                    "Название опроса должно быть не длиннее " + TITLE_MAX_LENGTH + " символов");
        }
        return trimmed;
    }

    private static boolean isTitleSpace(char character) {
        return character == '\uFEFF' || Character.isWhitespace(character) || Character.isSpaceChar(character);
    }

    /** Пустое описание хранится как его отсутствие. */
    static String normalizedDescription(String description) {
        return description == null || description.isBlank() ? null : description;
    }
}
