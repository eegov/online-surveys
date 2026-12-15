package io.github.eegov.surveys.submission;

/** Опрос доступен только вошедшим пользователям, а запрос пришёл от гостя. */
class LoginRequiredException extends SecurityException {

    LoginRequiredException() {
        super("Войдите для прохождения опроса");
    }
}
