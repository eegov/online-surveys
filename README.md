# Онлайн-опросы

Web-приложение для создания и проведения онлайн-опросов: автор создаёт опрос, публикует его по ссылке
и смотрит результаты, респондент проходит опрос по ссылке.

## Структура

| Папка | Содержимое |
|---|---|
| `server/` | сервер: Java 21, Spring Boot 4, PostgreSQL, Flyway, сборка Maven |
| `client/` | клиент: React, TypeScript, Vite, React Router |
| `scripts/` | запуск проекта, проверки, сбор метрик качества и работа с YouGile |
| `.github/workflows/` | пайплайны CI, проверки PR, релиз |
| `compose.yaml` | PostgreSQL для локальной разработки |

## Запуск для разработки

Нужны JDK 21, Node.js 24 и Docker.

```bash
npm install   # один раз: hook проверки сообщений коммитов
npm run dev   # PostgreSQL в Docker, сервер на http://localhost:8080, клиент на http://localhost:5173
```

`npm run dev` поднимает PostgreSQL из `compose.yaml`, при первом запуске ставит зависимости клиента и запускает
сервер и клиент в одном окне, строки каждого помечены `[server]` и `[client]`. Ctrl+C останавливает сервер
и клиент, контейнер базы остаётся работать (`docker compose down` его остановит).

Те же шаги по отдельности:

```bash
docker compose up -d                     # PostgreSQL на localhost:5432
cd server && ./mvnw spring-boot:run      # сервер на http://localhost:8080
cd client && npm install && npm run dev  # клиент на http://localhost:5173
```

Проверка связи клиента, сервера и базы данных: на главной странице клиента выводится версия PostgreSQL,
которую сервер прочитал из базы (`GET /api/health`).

## Профили сервера

По умолчанию сервер запускается с профилем `dev` и подключается к PostgreSQL из `compose.yaml`.
В обоих профилях параметры подключения задаются через `DB_URL` (JDBC URL), `DB_USER` и `DB_PASSWORD`.
В `dev` для них есть локальные значения по умолчанию. Для `prod` передайте все три переменные в окружение процесса.

После сборки сервера командой `./mvnw package` из каталога `server/` профиль можно выбрать при запуске:

```bash
java -jar target/survey-server.jar --spring.profiles.active=dev
java -jar target/survey-server.jar --spring.profiles.active=prod
```

Запускайте одну команду за раз. Активный профиль виден в журнале Spring Boot.
Для проверки соединения откройте `http://localhost:8080/api/health`: статус `UP` и версия PostgreSQL подтверждают чтение из базы.

## Проверки

Из корня репозитория запустите одну из команд. Нужны Node.js 24 и npm, для сервера также JDK 21
и работающий Docker. В PowerShell можно использовать `npm.cmd` вместо `npm`.

```bash
npm run verify          # сначала сервер, затем клиент
npm run verify:server   # Checkstyle, Maven verify, тесты с покрытием и сборка JAR
npm run verify:client   # ESLint, Prettier, Vitest с покрытием и сборка клиента
```

При первом сбое команда возвращает ненулевой код и пропускает оставшиеся шаги. Любое предупреждение
или ошибка Checkstyle и ESLint останавливает проверку. Если каталога `client/node_modules` нет,
перед проверкой клиента скрипт выполняет `npm ci` в `client/`.

Maven Wrapper запускает модульные тесты через Surefire и интеграционные через Failsafe.
Testcontainers сам поднимает PostgreSQL в Docker. Запускать базу из `compose.yaml` для тестов не нужно.
В `DataModelIT` тест `surveyIsSavedAndRead` проверяет запись опроса и чтение из базы после очистки контекста JPA.

| Отчёт | Сервер | Клиент |
|---|---|---|
| Линтер | `server/target/checkstyle-result.xml` | `client/reports/eslint.json` после отдельного запуска `npm --prefix client run lint:report` |
| Тесты | `server/target/surefire-reports/`, `server/target/failsafe-reports/` | `client/reports/junit.xml` |
| Покрытие | `server/target/site/jacoco/index.html` | `client/coverage/index.html` |

## Порядок работы

Правила коммитов, ветвления, слияния, релизов и состав метрик описаны в [CONTRIBUTING.md](CONTRIBUTING.md).
