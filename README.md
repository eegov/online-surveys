# Онлайн-опросы

Web-приложение для создания и проведения онлайн-опросов: автор создаёт опрос, публикует его по ссылке
и смотрит результаты, респондент проходит опрос по ссылке.

## Структура

| Папка | Содержимое |
|---|---|
| `server/` | сервер: Java 21, Spring Boot 4, PostgreSQL, Flyway, сборка Maven |
| `client/` | клиент: React, TypeScript, Vite, React Router |
| `scripts/` | скрипт сбора метрик качества |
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

```bash
cd server && ./mvnw checkstyle:check verify   # линтер, модульные и интеграционные тесты, покрытие
cd client && npm run lint && npm run format:check && npm test && npm run build
```

Интеграционные тесты сервера запускают PostgreSQL в Docker через Testcontainers, поэтому Docker должен работать.

## Порядок работы

Правила коммитов, ветвления, слияния, релизов и состав метрик описаны в [CONTRIBUTING.md](CONTRIBUTING.md).
