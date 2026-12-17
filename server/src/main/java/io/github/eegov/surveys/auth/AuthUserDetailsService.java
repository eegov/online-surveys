package io.github.eegov.surveys.auth;

import io.github.eegov.surveys.user.UserRepository;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.stereotype.Service;

/**
 * Загружает пользователя для проверки пароля при входе. Логин ищется без учёта регистра.
 */
@Service
public class AuthUserDetailsService implements UserDetailsService {

    private final UserRepository users;

    public AuthUserDetailsService(UserRepository users) {
        this.users = users;
    }

    @Override
    public UserDetails loadUserByUsername(String login) {
        return users.findByLoginIgnoreCase(AuthService.normalizeLogin(login))
                .map(AuthUser::new)
                .orElseThrow(() -> new UsernameNotFoundException("User not found"));
    }
}
