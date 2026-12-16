package io.github.eegov.surveys.survey;

/**
 * Генератор случайных непредсказуемых публичных идентификаторов для ссылок на опросы.
 */
@FunctionalInterface
public interface PublicIdGenerator {

    /** Возвращает новый URL-безопасный идентификатор, подходящий для ограничения {@code ck_survey_public_id_format}. */
    String generate();
}
