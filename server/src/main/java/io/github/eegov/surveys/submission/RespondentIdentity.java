package io.github.eegov.surveys.submission;

/**
 * Кто проходит опрос, по мнению сервера: значения для столбцов {@code respondent_key}, {@code user_id} и
 * {@code is_test} прохождения.
 *
 * @param key    ключ респондента без персональных данных: {@code browser:<SHA-256 метки>}, {@code user:<id>}
 *               или {@code test:<id автора>}
 * @param userId вошедший пользователь, если его учётная запись определяет респондента; иначе {@code null}
 * @param test   тестовое прохождение автора: не расходует лимит и не входит в статистику
 */
record RespondentIdentity(String key, Long userId, boolean test) {

    RespondentIdentity {
        if (key == null || key.isBlank()) {
            throw new IllegalArgumentException("Не задан ключ респондента");
        }
        if (test && userId == null) {
            throw new IllegalArgumentException("Тестовое прохождение без автора");
        }
    }
}
