package io.github.eegov.surveys.survey;

/**
 * Опрос не найден среди опросов автора. Чужой и несуществующий опрос не различаются,
 * чтобы по ответу нельзя было узнать, что опрос с таким идентификатором есть у другого автора.
 */
public class SurveyNotFoundException extends RuntimeException {

    public SurveyNotFoundException(Long surveyId) {
        super("Опрос не найден: " + surveyId);
    }
}
