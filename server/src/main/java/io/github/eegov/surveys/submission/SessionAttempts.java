package io.github.eegov.surveys.submission;

import io.github.eegov.surveys.submission.SubmissionService.Attempt;
import jakarta.servlet.http.HttpSession;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Pattern;
import org.springframework.web.util.WebUtils;

/**
 * Открытые формы одной HTTP-сессии. Клиент знает только непрозрачный ключ формы: номер прохождения, снимок вопросов
 * и респондент хранятся здесь. Каждая вкладка получает свой ключ. Ключ действует только в своей сессии и только
 * для своего опроса.
 *
 * <p>Объём ограничен: не больше {@link #MAX_OPEN} неотправленных форм и {@link #MAX_ACCEPTED} принятых.
 * При переполнении вытесняется самая старая запись того же вида, поэтому новые вкладки не вытесняют подтверждение
 * принятой отправки. Срок неотправленной формы {@link #FORM_TTL} от открытия. Принятая отправка подтверждается
 * повтором ещё {@link #CONFIRMATION_TTL}. Обе записи живут не дольше самой сессии. Просроченные записи удаляются
 * при каждом обращении.
 *
 * <p>Объект живёт в памяти сервера и не сериализуется: при перезапуске сервера открытые формы теряются вместе с
 * сессиями.
 */
final class SessionAttempts {

    static final Duration FORM_TTL = Duration.ofHours(2);
    static final Duration CONFIRMATION_TTL = Duration.ofHours(24);
    static final int MAX_OPEN = 16;
    static final int MAX_ACCEPTED = 16;

    private static final String ATTRIBUTE = SessionAttempts.class.getName();
    private static final int KEY_BYTES = 16;
    private static final Pattern KEY_FORMAT = Pattern.compile("[A-Za-z0-9_-]{22}");
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Base64.Encoder ENCODER = Base64.getUrlEncoder().withoutPadding();

    private final Map<String, Entry> entries = new LinkedHashMap<>();

    /** Хранилище форм сессии: создаётся при первом обращении, одно на сессию даже при параллельных запросах. */
    static SessionAttempts of(HttpSession session) {
        synchronized (WebUtils.getSessionMutex(session)) {
            if (session.getAttribute(ATTRIBUTE) instanceof SessionAttempts existing) {
                return existing;
            }
            SessionAttempts created = new SessionAttempts();
            session.setAttribute(ATTRIBUTE, created);
            return created;
        }
    }

    /** Запоминает открытую форму и возвращает её новый ключ: 128 случайных бит в URL-безопасном Base64. */
    synchronized String add(Attempt attempt, Instant now) {
        removeExpired(now);
        while (count(false) >= MAX_OPEN) {
            removeOldest(false);
        }
        String key;
        do {
            byte[] bytes = new byte[KEY_BYTES];
            RANDOM.nextBytes(bytes);
            key = ENCODER.encodeToString(bytes);
        } while (entries.containsKey(key));
        entries.put(key, new Entry(attempt, now));
        return key;
    }

    /** Форма по ключу. Пусто, если ключ неизвестен, просрочен, некорректен или выдан для другого опроса. */
    synchronized Optional<Attempt> find(String key, long surveyId, Instant now) {
        removeExpired(now);
        if (key == null || !KEY_FORMAT.matcher(key).matches()) {
            return Optional.empty();
        }
        Entry entry = entries.get(key);
        if (entry == null || entry.attempt.form().id() != surveyId) {
            return Optional.empty();
        }
        return Optional.of(entry.attempt);
    }

    /** Отмечает, что отправка по ключу сохранена: с этого момента запись хранится как подтверждение. */
    synchronized void accept(String key, Instant now) {
        Entry entry = entries.get(key);
        if (entry == null || entry.accepted != null) {
            return;
        }
        entry.accepted = now;
        while (count(true) > MAX_ACCEPTED) {
            removeOldest(true);
        }
    }

    synchronized int size() {
        return entries.size();
    }

    private void removeExpired(Instant now) {
        entries.values().removeIf(entry -> !now.isBefore(entry.expiresAt()));
    }

    private long count(boolean accepted) {
        return entries.values().stream().filter(entry -> entry.isAccepted() == accepted).count();
    }

    private void removeOldest(boolean accepted) {
        Comparator<Map.Entry<String, Entry>> age = Comparator.comparing(
                item -> accepted ? item.getValue().accepted : item.getValue().opened);
        entries.entrySet().stream()
                .filter(item -> item.getValue().isAccepted() == accepted)
                .min(age)
                .map(Map.Entry::getKey)
                .ifPresent(entries::remove);
    }

    private static final class Entry {
        private final Attempt attempt;
        private final Instant opened;
        private Instant accepted;

        private Entry(Attempt attempt, Instant opened) {
            this.attempt = attempt;
            this.opened = opened;
        }

        private boolean isAccepted() {
            return accepted != null;
        }

        private Instant expiresAt() {
            return accepted == null ? opened.plus(FORM_TTL) : accepted.plus(CONFIRMATION_TTL);
        }
    }
}
