package io.github.eegov.surveys.submission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.eegov.surveys.auth.AuthUser;
import io.github.eegov.surveys.survey.AccessMode;
import io.github.eegov.surveys.survey.Survey;
import io.github.eegov.surveys.user.User;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.util.ReflectionUtils;

class RespondentIdentitiesTest {

    private static final long AUTHOR_ID = 7;
    private static final long OTHER_ID = 8;
    private static final String LABEL = "AAAAAAAAAAAAAAAAAAAAAA";
    private static final String OTHER_LABEL = "BBBBBBBBBBBBBBBBBBBBBB";
    /** Префикс и SHA-256 в base64url без выравнивания. */
    private static final int BROWSER_KEY_LENGTH = "browser:".length() + 43;

    private final RespondentIdentities identities = new RespondentIdentities();
    private final AuthUser author = authUser(AUTHOR_ID, "author@example.com");
    private final AuthUser other = authUser(OTHER_ID, "other@example.com");

    @Test
    void openSurveyIdentifiesBrowserAnonymouslyEvenForSignedInVisitor() {
        Survey survey = survey(AccessMode.OPEN);

        RespondentIdentity guest = identities.respondent(survey, null, LABEL);
        RespondentIdentity signedIn = identities.respondent(survey, other, LABEL);

        assertThat(guest).isEqualTo(signedIn);
        assertThat(guest.key()).startsWith(RespondentIdentities.BROWSER_PREFIX).doesNotContain(LABEL)
                .hasSize(BROWSER_KEY_LENGTH);
        assertThat(guest.userId()).isNull();
        assertThat(guest.test()).isFalse();
        assertThat(identities.respondent(survey, null, OTHER_LABEL).key()).isNotEqualTo(guest.key());
    }

    @Test
    void openSurveyRequiresValidBrowserLabel() {
        Survey survey = survey(AccessMode.OPEN);
        for (String label : new String[] {null, "", "short", LABEL + "A"}) {
            assertThatThrownBy(() -> identities.respondent(survey, other, label))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void authenticatedSurveyIdentifiesAccountWithoutPersonalData() {
        Survey survey = survey(AccessMode.AUTHENTICATED);

        RespondentIdentity identity = identities.respondent(survey, other, LABEL);

        assertThat(identity).isEqualTo(new RespondentIdentity("user:" + OTHER_ID, OTHER_ID, false));
        assertThat(identities.respondent(survey, other, OTHER_LABEL)).isEqualTo(identity);
        assertThat(identity.key()).doesNotContain("@", "other");
        assertThatThrownBy(() -> identities.respondent(survey, null, LABEL))
                .isInstanceOf(LoginRequiredException.class);
    }

    @Test
    void onlyAuthorGetsTestIdentityAlsoOnOwnPublicLink() {
        for (AccessMode mode : AccessMode.values()) {
            Survey survey = survey(mode);

            RespondentIdentity test = identities.authorTest(survey, author);

            assertThat(test).isEqualTo(new RespondentIdentity("test:" + AUTHOR_ID, AUTHOR_ID, true));
            assertThat(identities.respondent(survey, author, LABEL)).isEqualTo(test);
            assertThat(identities.respondent(survey, author, null)).isEqualTo(test);
            assertThat(identities.respondent(survey, other, LABEL).test()).isFalse();
            assertThatThrownBy(() -> identities.authorTest(survey, other))
                    .isInstanceOf(NotSurveyAuthorException.class);
            assertThatThrownBy(() -> identities.authorTest(survey, null))
                    .isInstanceOf(LoginRequiredException.class);
        }
    }

    @Test
    void identityRejectsEmptyKeyAndTestWithoutAuthor() {
        assertThatThrownBy(() -> new RespondentIdentity(" ", null, false)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new RespondentIdentity(null, 1L, false)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new RespondentIdentity("test:1", null, true))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private static Survey survey(AccessMode mode) {
        User owner = new User("author@example.com", "hash");
        ReflectionTestUtils.setField(owner, "id", AUTHOR_ID);
        Survey survey = new Survey(owner, "Опрос");
        survey.setAccessMode(mode);
        return survey;
    }

    private static AuthUser authUser(long id, String login) {
        User user = new User(login, "hash");
        ReflectionTestUtils.setField(user, "id", id);
        try {
            return ReflectionUtils.accessibleConstructor(AuthUser.class, User.class).newInstance(user);
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException(e);
        }
    }
}
