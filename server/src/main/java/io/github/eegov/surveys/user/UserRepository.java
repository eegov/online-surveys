package io.github.eegov.surveys.user;

import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/**
 * Хранилище пользователей.
 */
public interface UserRepository extends JpaRepository<User, Long> {

    Optional<User> findByLogin(String login);

    /** Поиск без учёта регистра: то же выражение {@code lower(login)}, что в уникальном индексе схемы. */
    @Query("select u from User u where lower(u.login) = lower(:login)")
    Optional<User> findByLoginIgnoreCase(@Param("login") String login);
}
