package io.github.eegov.surveys.survey;

import java.security.SecureRandom;
import java.util.Base64;
import org.springframework.stereotype.Component;

/**
 * Криптостойкий генератор публичного идентификатора: 128 случайных бит в URL-безопасном Base64 без выравнивания
 * (22 символа из алфавита {@code [A-Za-z0-9_-]}).
 */
@Component
public class SecurePublicIdGenerator implements PublicIdGenerator {

    private static final int ENTROPY_BYTES = 16;

    private final SecureRandom random = new SecureRandom();
    private final Base64.Encoder encoder = Base64.getUrlEncoder().withoutPadding();

    @Override
    public String generate() {
        byte[] bytes = new byte[ENTROPY_BYTES];
        random.nextBytes(bytes);
        return encoder.encodeToString(bytes);
    }
}
