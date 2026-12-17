package io.github.eegov.surveys.survey;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import io.github.eegov.surveys.user.User;
import jakarta.persistence.EntityManager;
import jakarta.persistence.TypedQuery;
import java.lang.reflect.Field;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

/**
 * Модульные проверки генератора публичных идентификаторов, валидации формата и защиты от коллизий.
 */
class SurveyPublicationServiceTest {

    private static final int SAMPLE_COUNT = 50;
    private static final int EXPECTED_GENERATOR_LENGTH = 22;
    private static final int MAX_PUBLIC_ID_LENGTH = 64;
    private static final Long AUTHOR_ID = 10L;
    private static final Long SURVEY_ID = 20L;
    private static final Long EXISTING_SURVEY_ID = 99L;

    @Test
    void secureGeneratorProducesDistinctUrlSafeIdentifiers() {
        SecurePublicIdGenerator generator = new SecurePublicIdGenerator();
        Set<String> generated = new HashSet<>();

        for (int i = 0; i < SAMPLE_COUNT; i++) {
            String id = generator.generate();
            assertThat(id).hasSize(EXPECTED_GENERATOR_LENGTH);
            assertThat(SurveyPublicationService.isValidPublicIdFormat(id)).isTrue();
            generated.add(id);
        }

        assertThat(generated).hasSize(SAMPLE_COUNT);
    }

    @Test
    void publicIdFormatValidationRejectsMalformedValues() {
        assertThat(SurveyPublicationService.isValidPublicIdFormat("AbCdEfGh12345678_-")).isTrue();
        assertThat(SurveyPublicationService.isValidPublicIdFormat("a".repeat(MAX_PUBLIC_ID_LENGTH))).isTrue();
        assertThat(SurveyPublicationService.isValidPublicIdFormat(null)).isFalse();
        assertThat(SurveyPublicationService.isValidPublicIdFormat("")).isFalse();
        assertThat(SurveyPublicationService.isValidPublicIdFormat("short12345")).isFalse();
        assertThat(SurveyPublicationService.isValidPublicIdFormat("a".repeat(MAX_PUBLIC_ID_LENGTH + 1))).isFalse();
        assertThat(SurveyPublicationService.isValidPublicIdFormat("validLengthWith/Slash1")).isFalse();
        assertThat(SurveyPublicationService.isValidPublicIdFormat("validLength WithSpace1")).isFalse();
    }

    @Test
    void publishRetriesWhenGeneratedIdCollides() throws Exception {
        EntityManager entityManager = mock(EntityManager.class);
        @SuppressWarnings("unchecked")
        TypedQuery<Long> existsQuery = mock(TypedQuery.class);
        Survey survey = surveyWithIds(AUTHOR_ID, SURVEY_ID);

        when(entityManager.find(Survey.class, SURVEY_ID)).thenReturn(survey);
        when(entityManager.createQuery(anyString(), eq(Long.class))).thenReturn(existsQuery);
        when(existsQuery.setParameter(eq("publicId"), any())).thenReturn(existsQuery);
        when(existsQuery.setMaxResults(anyInt())).thenReturn(existsQuery);
        when(existsQuery.getResultList()).thenReturn(List.of(EXISTING_SURVEY_ID), List.of());

        AtomicInteger calls = new AtomicInteger();
        PublicIdGenerator generator = () -> calls.getAndIncrement() == 0
                ? "colliding_public_id_01"
                : "fresh_public_id_value2";
        SurveyPublicationService service = new SurveyPublicationService(entityManager, generator);

        SurveyPublication published = service.publish(AUTHOR_ID, SURVEY_ID);

        assertThat(published.status()).isEqualTo(SurveyStatus.PUBLISHED);
        assertThat(published.publicId()).isEqualTo("fresh_public_id_value2");
        assertThat(published.publicPath()).isEqualTo("/s/fresh_public_id_value2");
    }

    @Test
    void publishFailsWhenGeneratorExhaustsAttemptsOrReturnsInvalidId() throws Exception {
        EntityManager entityManager = mock(EntityManager.class);
        @SuppressWarnings("unchecked")
        TypedQuery<Long> existsQuery = mock(TypedQuery.class);
        Survey first = surveyWithIds(AUTHOR_ID, SURVEY_ID);

        when(entityManager.find(Survey.class, SURVEY_ID)).thenReturn(first);
        when(entityManager.createQuery(anyString(), eq(Long.class))).thenReturn(existsQuery);
        when(existsQuery.setParameter(eq("publicId"), any())).thenReturn(existsQuery);
        when(existsQuery.setMaxResults(anyInt())).thenReturn(existsQuery);
        when(existsQuery.getResultList()).thenReturn(List.of(EXISTING_SURVEY_ID));

        SurveyPublicationService collidingService = new SurveyPublicationService(
                entityManager, () -> "always_colliding_id_01");
        assertThatThrownBy(() -> collidingService.publish(AUTHOR_ID, SURVEY_ID))
                .isInstanceOf(IllegalStateException.class);

        SurveyPublicationService invalidService = new SurveyPublicationService(entityManager, () -> "bad/id");
        assertThatThrownBy(() -> invalidService.publish(AUTHOR_ID, SURVEY_ID))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void nullAuthorOrSurveyIdIsTreatedAsNotFound() {
        EntityManager entityManager = mock(EntityManager.class);
        SurveyPublicationService service = new SurveyPublicationService(entityManager, new SecurePublicIdGenerator());

        assertThatThrownBy(() -> service.getPublication(null, SURVEY_ID))
                .isInstanceOf(SurveyPublicationNotFoundException.class);
        assertThatThrownBy(() -> service.getPublication(AUTHOR_ID, null))
                .isInstanceOf(SurveyPublicationNotFoundException.class);
        assertThat(service.findByPublicId(null)).isEmpty();
        assertThat(service.findByPublicId("bad")).isEmpty();
    }

    private static Survey surveyWithIds(Long authorId, Long surveyId) throws Exception {
        User author = new User("author@example.com", "hash");
        setField(author, "id", authorId);
        Survey survey = new Survey(author, "Опрос");
        setField(survey, "id", surveyId);
        return survey;
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }
}
