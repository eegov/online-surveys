ALTER TABLE users RENAME COLUMN email TO login;
ALTER INDEX uk_users_email RENAME TO uk_users_login;

-- PostgreSQL 18 хранит NOT NULL как именованное ограничение.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'users'::regclass
          AND conname = 'users_email_not_null'
          AND contype = 'n'
    ) THEN
        ALTER TABLE users RENAME CONSTRAINT users_email_not_null TO users_login_not_null;
    END IF;
END $$;
