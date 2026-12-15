package io.github.eegov.surveys.survey;

/**
 * Опрос, вопрос или вариант ответа не найден среди данных автора. Чужие данные не отличаются
 * от несуществующих, чтобы по ответу нельзя было узнать, есть ли такой идентификатор.
 */
public class SurveyContentNotFoundException extends RuntimeException {

    public SurveyContentNotFoundException(String kind, Long id) {
        super(kind + " не найден: " + id);
    }
}
