package io.github.eegov.surveys.survey;

import java.util.List;

/**
 * Новый порядок идентификаторов вопросов или вариантов ответа.
 *
 * @param ids перестановка всех текущих идентификаторов без пропусков и повторов
 */
public record ReorderIdsRequest(List<Long> ids) {
}
