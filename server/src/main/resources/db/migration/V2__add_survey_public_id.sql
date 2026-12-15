-- Публичный идентификатор опроса для ссылки респондента.
-- У черновика (DRAFT) ссылки нет (NULL); при первой публикации назначается случайный идентификатор,
-- который сохраняется при закрытии и повторном открытии опроса.

ALTER TABLE survey
    ADD COLUMN public_id VARCHAR(64);

-- Поддержка ранее созданных опубликованных и закрытых опросов: каждому назначается случайный идентификатор.
UPDATE survey
SET public_id = replace(gen_random_uuid()::text, '-', '')
WHERE status <> 'DRAFT' AND public_id IS NULL;

CREATE UNIQUE INDEX uk_survey_public_id ON survey (public_id);

ALTER TABLE survey
    ADD CONSTRAINT ck_survey_public_id_draft
        CHECK (status <> 'DRAFT' OR public_id IS NULL),
    ADD CONSTRAINT ck_survey_public_id_format
        CHECK (public_id IS NULL OR public_id ~ '^[A-Za-z0-9_-]{16,64}$');
