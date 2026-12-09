package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.survey.AnswerOption;
import io.github.eegov.surveys.survey.Question;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

/**
 * Ответ на вопрос в прохождении. На каждый выбранный вариант своя строка;
 * текстовый ответ и текст варианта «Другое» хранятся в {@code textValue} без варианта.
 */
@Entity
@Table(name = "answer")
public class Answer {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "submission_id", nullable = false)
    private Submission submission;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "question_id", nullable = false)
    private Question question;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "option_id")
    private AnswerOption option;

    @Column(name = "text_value", columnDefinition = "text")
    private String textValue;

    protected Answer() {
    }

    private Answer(Submission submission, Question question, AnswerOption option, String textValue) {
        this.submission = submission;
        this.question = question;
        this.option = option;
        this.textValue = textValue;
    }

    /** Выбранный вариант ответа. */
    public static Answer ofOption(Submission submission, AnswerOption option) {
        return new Answer(submission, option.getQuestion(), option, null);
    }

    /** Текстовый ответ или текст варианта «Другое». */
    public static Answer ofText(Submission submission, Question question, String textValue) {
        return new Answer(submission, question, null, textValue);
    }

    public Long getId() {
        return id;
    }

    public Submission getSubmission() {
        return submission;
    }

    public Question getQuestion() {
        return question;
    }

    public AnswerOption getOption() {
        return option;
    }

    public String getTextValue() {
        return textValue;
    }
}
