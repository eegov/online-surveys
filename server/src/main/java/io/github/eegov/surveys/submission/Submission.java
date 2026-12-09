package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.survey.Survey;
import io.github.eegov.surveys.user.User;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import java.time.Instant;

/**
 * Прохождение: один факт заполнения и отправки формы опроса одним респондентом.
 */
@Entity
@Table(name = "submission")
public class Submission {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "survey_id", nullable = false)
    private Survey survey;

    /** Метка браузера в открытом режиме или учётная запись в режиме «только для авторизованных». */
    @Column(name = "respondent_key", nullable = false)
    private String respondentKey;

    /** Вошедший пользователь, если респондент авторизован. */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "user_id")
    private User user;

    /** Тестовое прохождение автора: не расходует лимит и не входит в статистику. */
    @Column(name = "is_test", nullable = false)
    private boolean test;

    @Column(name = "submitted_at", nullable = false, updatable = false)
    private Instant submittedAt = Instant.now();

    protected Submission() {
    }

    public Submission(Survey survey, String respondentKey, User user, boolean test) {
        this.survey = survey;
        this.respondentKey = respondentKey;
        this.user = user;
        this.test = test;
    }

    public Long getId() {
        return id;
    }

    public Survey getSurvey() {
        return survey;
    }

    public String getRespondentKey() {
        return respondentKey;
    }

    public User getUser() {
        return user;
    }

    public boolean isTest() {
        return test;
    }

    public Instant getSubmittedAt() {
        return submittedAt;
    }
}
