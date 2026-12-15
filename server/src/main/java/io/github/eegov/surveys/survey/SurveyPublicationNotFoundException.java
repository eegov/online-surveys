package io.github.eegov.surveys.survey;

/**
 * Опрос не найден или принадлежит другому автору: оба случая намеренно не различаются,
 * чтобы не раскрывать существование чужих опросов.
 */
public class SurveyPublicationNotFoundException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public SurveyPublicationNotFoundException(Long surveyId) {
        super("Опрос не найден: " + surveyId);
    }
}
