package io.github.eegov.surveys.survey;

import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityNotFoundException;
import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Публикация опроса, получение ссылки, закрытие и повторное открытие приёма ответов,
 * а также внутренний поиск опубликованного или закрытого опроса по публичному идентификатору.
 *
 * <p>Идентификатор автора передаётся вызывающим слоем из аутентифицированной сессии.
 * Чужой и несуществующий опрос не различаются ({@link SurveyPublicationNotFoundException}),
 * а чужая строка не блокируется: владелец проверяется до взятия {@link LockModeType#PESSIMISTIC_WRITE}.
 * Изменяющие переходы перечитывают строку под блокировкой, чтобы конкурентные запросы не нарушили
 * допустимые переходы и не перезаписали публичный идентификатор.
 */
@Service
@Transactional
public class SurveyPublicationService {

    private static final int MAX_PUBLIC_ID_ATTEMPTS = 5;
    private static final Pattern PUBLIC_ID_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{16,64}$");

    private final EntityManager entityManager;
    private final PublicIdGenerator publicIdGenerator;

    public SurveyPublicationService(EntityManager entityManager, PublicIdGenerator publicIdGenerator) {
        this.entityManager = entityManager;
        this.publicIdGenerator = publicIdGenerator;
    }

    /** Возвращает текущее состояние публикации и относительный путь ссылки для владельца опроса. */
    @Transactional(readOnly = true)
    public SurveyPublication getPublication(Long authorId, Long surveyId) {
        return SurveyPublication.of(findOwnedSurvey(authorId, surveyId, LockModeType.NONE));
    }

    /**
     * Переводит черновик в опубликованное состояние и назначает случайный публичный идентификатор.
     *
     * @throws SurveyPublicationNotFoundException если опрос не существует или принадлежит другому автору
     * @throws InvalidSurveyStateException        если опрос уже опубликован или закрыт
     */
    public SurveyPublication publish(Long authorId, Long surveyId) {
        Survey survey = findOwnedSurvey(authorId, surveyId, LockModeType.PESSIMISTIC_WRITE);
        if (survey.getStatus() != SurveyStatus.DRAFT) {
            throw invalidPublish(survey.getStatus());
        }
        survey.setPublicId(generateUniquePublicId());
        survey.setStatus(SurveyStatus.PUBLISHED);
        entityManager.flush();
        return SurveyPublication.of(survey);
    }

    /**
     * Закрывает приём ответов опубликованного опроса, сохраняя прежний публичный идентификатор.
     *
     * @throws SurveyPublicationNotFoundException если опрос не существует или принадлежит другому автору
     * @throws InvalidSurveyStateException        если опрос не находится в состоянии {@link SurveyStatus#PUBLISHED}
     */
    public SurveyPublication close(Long authorId, Long surveyId) {
        Survey survey = findOwnedSurvey(authorId, surveyId, LockModeType.PESSIMISTIC_WRITE);
        if (survey.getStatus() != SurveyStatus.PUBLISHED) {
            throw invalidClose(survey.getStatus());
        }
        ensurePublicId(survey);
        survey.setStatus(SurveyStatus.CLOSED);
        entityManager.flush();
        return SurveyPublication.of(survey);
    }

    /**
     * Повторно открывает приём ответов закрытого опроса, сохраняя прежний публичный идентификатор.
     *
     * @throws SurveyPublicationNotFoundException если опрос не существует или принадлежит другому автору
     * @throws InvalidSurveyStateException        если опрос не находится в состоянии {@link SurveyStatus#CLOSED}
     */
    public SurveyPublication reopen(Long authorId, Long surveyId) {
        Survey survey = findOwnedSurvey(authorId, surveyId, LockModeType.PESSIMISTIC_WRITE);
        if (survey.getStatus() != SurveyStatus.CLOSED) {
            throw invalidReopen(survey.getStatus());
        }
        ensurePublicId(survey);
        survey.setStatus(SurveyStatus.PUBLISHED);
        entityManager.flush();
        return SurveyPublication.of(survey);
    }

    /**
     * Внутренний поиск опубликованного или закрытого опроса по публичному идентификатору
     * без загрузки вопросов, вариантов ответа и данных автора. Черновики и некорректные
     * идентификаторы не возвращаются.
     */
    @Transactional(readOnly = true)
    public Optional<PublicSurveyRef> findByPublicId(String publicId) {
        if (!isValidPublicIdFormat(publicId)) {
            return Optional.empty();
        }
        List<PublicSurveyRef> found = entityManager.createQuery("""
                        select new io.github.eegov.surveys.survey.PublicSurveyRef(
                            s.id, s.publicId, s.title, s.description, s.status, s.accessMode, s.attemptLimit)
                        from Survey s
                        where s.publicId = :publicId and s.status <> :draft
                        """, PublicSurveyRef.class)
                .setParameter("publicId", publicId)
                .setParameter("draft", SurveyStatus.DRAFT)
                .setMaxResults(1)
                .getResultList();
        return found.isEmpty() ? Optional.empty() : Optional.of(found.getFirst());
    }

    private Survey findOwnedSurvey(Long authorId, Long surveyId, LockModeType lock) {
        if (authorId == null || surveyId == null) {
            throw new SurveyPublicationNotFoundException(surveyId);
        }
        Survey survey = entityManager.find(Survey.class, surveyId);
        if (survey == null || !Objects.equals(survey.getAuthor().getId(), authorId)) {
            throw new SurveyPublicationNotFoundException(surveyId);
        }
        if (lock != LockModeType.NONE) {
            try {
                entityManager.refresh(survey, lock);
            } catch (EntityNotFoundException deletedMeanwhile) {
                throw new SurveyPublicationNotFoundException(surveyId);
            }
        }
        return survey;
    }

    private void ensurePublicId(Survey survey) {
        if (survey.getPublicId() == null) {
            survey.setPublicId(generateUniquePublicId());
        }
    }

    private String generateUniquePublicId() {
        for (int attempt = 0; attempt < MAX_PUBLIC_ID_ATTEMPTS; attempt++) {
            String candidate = publicIdGenerator.generate();
            if (!isValidPublicIdFormat(candidate)) {
                throw new IllegalStateException("Сгенерирован некорректный публичный идентификатор");
            }
            if (!publicIdExists(candidate)) {
                return candidate;
            }
        }
        throw new IllegalStateException("Не удалось подобрать уникальный публичный идентификатор");
    }

    private boolean publicIdExists(String publicId) {
        List<Long> found = entityManager.createQuery(
                        "select s.id from Survey s where s.publicId = :publicId", Long.class)
                .setParameter("publicId", publicId)
                .setMaxResults(1)
                .getResultList();
        return !found.isEmpty();
    }

    static boolean isValidPublicIdFormat(String publicId) {
        return publicId != null && PUBLIC_ID_PATTERN.matcher(publicId).matches();
    }

    private static InvalidSurveyStateException invalidPublish(SurveyStatus current) {
        String message = current == SurveyStatus.PUBLISHED
                ? "Опрос уже опубликован"
                : "Закрытый опрос нельзя опубликовать заново; откройте приём ответов повторно";
        return new InvalidSurveyStateException(message);
    }

    private static InvalidSurveyStateException invalidClose(SurveyStatus current) {
        String message = current == SurveyStatus.DRAFT
                ? "Нельзя закрыть неопубликованный опрос"
                : "Приём ответов уже закрыт";
        return new InvalidSurveyStateException(message);
    }

    private static InvalidSurveyStateException invalidReopen(SurveyStatus current) {
        String message = current == SurveyStatus.DRAFT
                ? "Нельзя повторно открыть неопубликованный опрос"
                : "Приём ответов уже открыт";
        return new InvalidSurveyStateException(message);
    }
}
