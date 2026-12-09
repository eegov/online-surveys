# Схема базы данных

Схема создаётся миграцией Flyway [V1__create_schema.sql](../server/src/main/resources/db/migration/V1__create_schema.sql).
Hibernate работает в режиме `ddl-auto: validate`: при запуске он сверяет сущности JPA со схемой и не меняет её.

```mermaid
erDiagram
    users ||--o{ survey : "автор"
    survey ||--o{ question : "содержит"
    question ||--o{ answer_option : "варианты"
    survey ||--o{ submission : "прохождения"
    users |o--o{ submission : "авторизованный респондент"
    submission ||--o{ answer : "ответы"
    question ||--o{ answer : "на вопрос"
    answer_option |o--o{ answer : "выбранный вариант"

    users {
        bigint id PK
        varchar email UK
        varchar password_hash
        timestamptz created_at
    }
    survey {
        bigint id PK
        bigint author_id FK
        varchar title
        text description
        varchar status "DRAFT, PUBLISHED, CLOSED"
        varchar access_mode "OPEN, AUTHENTICATED"
        int attempt_limit "NULL: без ограничения"
        timestamptz created_at
    }
    question {
        bigint id PK
        bigint survey_id FK
        int position
        varchar type "SINGLE_CHOICE, MULTIPLE_CHOICE, TEXT"
        varchar text
        boolean required
        boolean allow_other "вариант «Другое»"
    }
    answer_option {
        bigint id PK
        bigint question_id FK
        int position
        varchar text
    }
    submission {
        bigint id PK
        bigint survey_id FK
        varchar respondent_key "метка браузера или учётная запись"
        bigint user_id FK "NULL для анонимного"
        boolean is_test
        timestamptz submitted_at
    }
    answer {
        bigint id PK
        bigint submission_id FK
        bigint question_id FK
        bigint option_id FK "NULL для текста"
        text text_value "текст или «Другое»"
    }
```

| Сущность | Таблица | Назначение |
|---|---|---|
| Пользователь | `users` | автор опросов или авторизованный респондент; пароль хранится только в виде хеша |
| Опрос | `survey` | состояние, режим доступа и лимит прохождений на одного респондента |
| Вопрос | `question` | порядок в опросе (`position`), тип, обязательность, вариант «Другое» |
| Вариант ответа | `answer_option` | вариант вопроса с выбором, порядок в вопросе |
| Прохождение | `submission` | один факт отправки формы одним респондентом |
| Ответ | `answer` | строка на каждый выбранный вариант; текстовый ответ и «Другое» в `text_value` без варианта |

## Правила целостности

- Удаление опроса удаляет его вопросы, варианты, прохождения и ответы (`ON DELETE CASCADE` на всех внешних ключах
  цепочки). Удаление варианта удаляет ответы, в которых он выбран.
- Удаление пользователя удаляет его опросы, а в его прохождениях чужих опросов обнуляет `user_id`:
  `respondent_key` остаётся, и лимит по нему считается дальше.
- `attempt_limit` либо `NULL`, либо не меньше 1. Вариант «Другое» запрещён у текстового вопроса.
  В ответе заполнен вариант, текст или оба.
- Выбранный в ответе вариант принадлежит вопросу этого ответа: составной внешний ключ
  `(option_id, question_id)` ссылается на `answer_option (id, question_id)`.
- Email уникален без учёта регистра (уникальный индекс по `lower(email)`).
- Ключ респондента (`respondent_key`) выбран исследованием ONL-2: в открытом режиме это случайный UUID
  из HttpOnly-cookie, в режиме «только для авторизованных» идентификатор учётной записи.
  Индекс `ix_submission_survey_respondent (survey_id, respondent_key)` ускоряет подсчёт прохождений респондента
  при проверке лимита. Он не уникальный: при лимите N один респондент проходит опрос до N раз.
- Тестовые прохождения автора помечены `is_test = true`: они не расходуют лимит и не входят в статистику.
