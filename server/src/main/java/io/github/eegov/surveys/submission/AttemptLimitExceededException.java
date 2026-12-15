package io.github.eegov.surveys.submission;

/** Респондент исчерпал лимит прохождений опроса. */
class AttemptLimitExceededException extends IllegalStateException {

    AttemptLimitExceededException() {
        super("Лимит прохождений исчерпан");
    }
}
