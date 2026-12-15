package io.github.eegov.surveys.submission;

/** Повтор отправки формы, по которой уже сохранены другие ответы. */
class AnswersAlreadySubmittedException extends IllegalStateException {

    AnswersAlreadySubmittedException() {
        super("С этим номером уже отправлены другие ответы");
    }
}
