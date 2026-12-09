package io.github.eegov.surveys.user;

import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

/**
 * Хранилище пользователей.
 */
public interface UserRepository extends JpaRepository<User, Long> {

    Optional<User> findByEmail(String email);
}
