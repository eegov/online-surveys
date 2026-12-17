# Развёртывание

Production-сборка состоит из трёх контейнеров: PostgreSQL, сервер и клиент (Caddy с собранным SPA).
HTTPS и домен обслуживает внешний Caddy. На сервере это общий Caddy из `/opt/edge`, к которому подключены
и другие сервисы; локально его заменяет свой Caddy из `compose.local.yaml`.

```text
браузер ──HTTPS──> Caddy edge ──HTTP──> web (Caddy клиента, :80) ──/api──> server (:8080) ──> db (:5432)
                   сеть edge            сети edge и internal              сеть internal        сеть internal, том pgdata
```

## Файлы

| Файл | Назначение |
|---|---|
| `infra/prod/compose.yaml` | db, server, web без портов хоста; том `pgdata`; проверки готовности |
| `infra/prod/compose.edge.yaml` | на сервере: подключает web к внешней сети `edge` под именем `surveys-web` |
| `infra/prod/compose.local.yaml` | локально: свой Caddy на `127.0.0.1:29173` (http) и `127.0.0.1:29443` (https) |
| `infra/prod/edge/surveys.caddy` | сайт для общего Caddy, локально подключается тем же файлом |
| `infra/prod/edge/local.Caddyfile` | глобальные настройки локального Caddy |
| `infra/prod/.env.example` | пример файла окружения, единственная переменная `POSTGRES_PASSWORD` |
| `infra/prod/smoke-local.sh` | проверка локального стека через Caddy |

Секретов в репозитории нет. Пароль базы задаётся в файле окружения, заполненный `infra/prod/.env` не коммитится.
Без пароля compose не запустится: `required variable POSTGRES_PASSWORD is missing a value`.

Сервер запускается с `SERVER_FORWARDHEADERSSTRATEGY=native`: Tomcat берёт схему из `X-Forwarded-Proto`, который
ставит внешний Caddy, и cookie `JSESSIONID` и `XSRF-TOKEN` получают флаг `Secure`. Внутренний Caddy клиента эти
заголовки передаёт дальше (`trusted_proxies` в `client/Caddyfile`), Tomcat доверяет частным сетям Docker по умолчанию.

## Локальная проверка

Нужны Docker и Bash (в Windows Git Bash). Порты 29173 и 29443 только на `127.0.0.1`, имя проекта compose
`surveys-local`, свои сети и тома; стенды разработки на 5173, 8080 и 5432 не затрагиваются.

1. Файл окружения вне репозитория со случайным паролем, один раз (пароль нужен и при следующих запусках, потому что
   база в томе уже создана с ним):

   ```bash
   mkdir -p ~/.surveys-local
   printf 'POSTGRES_PASSWORD=%s\n' "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')" > ~/.surveys-local/env
   ```

2. Запуск одной командой из корня репозитория:

   ```bash
   docker compose --env-file ~/.surveys-local/env -f infra/prod/compose.yaml -f infra/prod/compose.local.yaml up -d --build --wait
   ```

   Команда завершается, когда db, server и web прошли проверки готовности и запущен edge
   (сертификат локального CA он выпускает в первые секунды, smoke-скрипт это дожидается).
   Адрес: `https://localhost:29443`. Сертификат выдан локальным CA Caddy, браузер предупредит о нём.
   `http://localhost:29173` перенаправляет на https с сохранением пути.

3. Проверка:

   ```bash
   bash infra/prod/smoke-local.sh ~/.surveys-local/env
   ```

   Скрипт проверяет `/api/health`, страницы SPA, перенаправление с http, атрибуты cookie за прокси, регистрацию,
   вход и `/api/auth/me`, затем пересоздаёт контейнеры (`down` без `-v`, `up --wait`) и входит тем же автором.
   В конце печатает `smoke: OK`. В базе стенда остаётся автор `smoke-<случайное>@example.test`.

4. Остановка: `docker compose ... down` с теми же `--env-file` и `-f`. Данные остаются в томе
   `surveys-local_pgdata`. Удалить стенд вместе с данными: `down -v` (только тома этого проекта).

Локально HSTS отключён (`SURVEYS_HSTS_MAX_AGE=0`), чтобы браузер не закрепил https за `localhost`
и не сломал стенды разработки по http.

## Сервер

Порядок для общего сервера с Caddy в `/opt/edge` (сеть `edge` создана заранее, Caddy слушает 80 и 443).

1. Код в `/opt/surveys` на выпускаемом теге:

   ```bash
   git clone --branch <тег> <адрес репозитория> /opt/surveys
   cd /opt/surveys
   test -f infra/prod/.env || cp infra/prod/.env.example infra/prod/.env
   ```

   В `infra/prod/.env` задать `POSTGRES_PASSWORD` (например, `openssl rand -hex 24`) и закрыть файл
   от других пользователей: `chmod 600 infra/prod/.env`.

2. Запуск, всегда с `-f`: `compose.yaml` в корне репозитория предназначен для разработки.

   ```bash
   sudo docker compose --env-file infra/prod/.env \
     -f infra/prod/compose.yaml -f infra/prod/compose.edge.yaml up -d --build --wait
   sudo docker compose --env-file infra/prod/.env \
     -f infra/prod/compose.yaml -f infra/prod/compose.edge.yaml ps -a
   ```

3. Сайт в общем Caddy:

   ```bash
   sudo cp infra/prod/edge/surveys.caddy /opt/edge/conf/sites/surveys.caddy
   # в /opt/edge/.env: SURVEYS_DOMAIN=<домен>
   cd /opt/edge && sudo docker compose up -d --force-recreate caddy
   ```

   Пересоздание нужно один раз, чтобы контейнер получил переменную `SURVEYS_DOMAIN`. Оно ненадолго прерывает
   все сайты общего Caddy. Дальнейшие правки файла сайта применяются без перезапуска:
   `sudo docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`.

   Клиент в сети `edge` доступен соседним контейнерам и доверяет заголовкам `X-Forwarded-*` от частных адресов,
   поэтому в `edge` должны работать только доверенные сервисы, и имя сервиса `web` там не должно повторяться.

4. Обновление: сначала дамп базы, затем `git fetch --tags && git checkout <новый тег>` в `/opt/surveys`
   и команда из шага 2. Миграции Flyway применяются при старте сервера.

   ```bash
   sudo docker compose --env-file infra/prod/.env -f infra/prod/compose.yaml \
     exec -T db pg_dump -U surveys -d surveys > ~/surveys-$(date +%F-%H%M).sql
   ```

## Проверки после развёртывания

1. `curl -sS https://<домен>/api/health`: `"status":"UP"` и версия PostgreSQL.
2. `https://<домен>/surveys` отдаёт страницу приложения; `http://<домен>` перенаправляет на https.
3. После входа `Set-Cookie` у `JSESSIONID` и `XSRF-TOKEN` содержит `Secure`, у `JSESSIONID` также `HttpOnly`
   и `SameSite=Lax`; ответы содержат `Strict-Transport-Security`.
4. С постороннего устройства: регистрация, создание опроса, публикация, прохождение по ссылке, просмотр результатов.
5. `docker compose ... restart` и повторный вход: данные на месте.

## Приёмка версии v1.0.0

17 декабря 2026 года владелец обновил систему на сервере и подтвердил её работу.
Docker Compose показал состояние `healthy` у сервисов `web`, `server` и `db`.
Запрос `GET /api/health` по HTTPS вернул `status: UP` и `up: true`.
Сервер подключился к PostgreSQL 18.6.

При проверке с телефона автор создал и опубликовал опрос. Участник прошёл его по ссылке.
Автор увидел одно завершённое прохождение. При лимите в одну попытку сервер отклонил повторную отправку.

Исходный код приложения и схема базы данных совпадают с v0.6.0.
