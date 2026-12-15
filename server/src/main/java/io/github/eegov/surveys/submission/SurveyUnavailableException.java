package io.github.eegov.surveys.submission;

/** Опрос не принимает ответы: не опубликован или закрыт. */
class SurveyUnavailableException extends RuntimeException {

    private final transient SurveyDenial denial;

    SurveyUnavailableException(SurveyDenial denial) {
        super(denial.message());
        this.denial = denial;
    }

    SurveyDenial denial() {
        return denial;
    }
}
