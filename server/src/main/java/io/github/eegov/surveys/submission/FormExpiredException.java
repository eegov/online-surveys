package io.github.eegov.surveys.submission;

/** Ключ формы неизвестен в этой сессии, просрочен или выдан для другого опроса. */
class FormExpiredException extends RuntimeException {

    FormExpiredException() {
        super("Форма устарела. Откройте опрос заново");
    }
}
