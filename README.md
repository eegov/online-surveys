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
| `infra/prod/` | production-запуск в Docker Compose за Caddy, см. [docs/deployment.md](docs/deployment.md) |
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

Запрос `GET /api/health` проверяет связь сервера с PostgreSQL. При доступной базе он возвращает статус `UP`.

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

## Docker-образы

`server/Dockerfile` собирает jar без тестов (они идут в CI) и запускает его на JRE с профилем `prod`.
`client/Dockerfile` собирает клиент и раздаёт его через Caddy (`client/Caddyfile`): адрес без файла
отдаёт `index.html`, запросы `/api/*` уходят на сервер по адресу из `API_UPSTREAM` (по умолчанию `server:8080`).
Внутренний Caddy слушает только HTTP на порту 80; HTTPS и домен остаются за внешним прокси.
Запуск всей системы за Caddy с постоянной базой и его локальная проверка описаны в [docs/deployment.md](docs/deployment.md).

Проверка образов в отдельной сети, со своей базой и без занятых портов разработки. Блок выполняется
в Bash из корня репозитория в подоболочке: при первой ошибке он останавливается, ожидание ограничено
`SMOKE_TIMEOUT` секундами, а при выходе удаляются только сеть, контейнеры и теги образов, созданные этим
запуском (по их ID и уникальным именам). Метка запуска включает время, PID подоболочки и случайное число,
а сеть с этим именем создаётся первой: Docker не создаёт вторую сеть с тем же именем, поэтому совпавшая метка
останавливает запуск до сборки, а уже существующий тег тоже прерывает его. Порт на `127.0.0.1` выбирает Docker,
поэтому порты других копий не заняты.

```bash
(
  set -euo pipefail
  export MSYS_NO_PATHCONV=1  # Git Bash в Windows не переписывает пути внутри контейнера
  run="surveys-smoke-$(date +%s)-$BASHPID-$RANDOM"
  timeout="${SMOKE_TIMEOUT:-120}"
  echo "smoke: $run, коммит $(git describe --always --dirty --abbrev=40 2>/dev/null || echo неизвестен)"
  containers=() images=() net=""
  cleanup() {
    local status=$?
    if ((${#containers[@]})); then docker rm -f "${containers[@]}" >/dev/null || status=1; fi
    if [[ -n "$net" ]]; then docker network rm "$net" >/dev/null || status=1; fi
    if ((${#images[@]})); then docker image rm "${images[@]}" >/dev/null || status=1; fi
    if ((status == 0)); then echo "smoke: OK"; else echo "smoke: FAILED" >&2; fi
    exit "$status"
  }
  trap cleanup EXIT
  trap 'exit 130' INT TERM
  # Повторяет проверку до успеха, но не дольше $timeout секунд и пока контейнер работает.
  wait_for() {
    local container=$1 deadline=$((SECONDS + timeout))
    shift
    until "$@" >/dev/null 2>&1; do
      [[ "$(docker inspect -f '{{.State.Running}}' "$container")" == true ]] || { echo "$container остановлен" >&2; return 1; }
      ((SECONDS < deadline)) || { echo "нет готовности за ${timeout} с: $*" >&2; return 1; }
      sleep 1
    done
  }
  # Контейнер сначала создаётся и попадает в список очистки, затем запускается; его ID в $started.
  start() {
    started=$(docker create "$@")
    containers+=("$started")
    docker start "$started" >/dev/null
  }
  # Код 200, нужный Content-Type и нужный текст в теле.
  check() {
    local url=$1 type=$2 text=$3 out
    out=$(curl -sS --max-time 10 -w '\n%{http_code} %{content_type}' "$url")
    [[ "${out##*$'\n'}" == "200 $type"* && "$out" == *"$text"* ]] || { echo "$url: ${out##*$'\n'}" >&2; return 1; }
    echo "$url: ${out##*$'\n'}"
  }

  # Сеть первой: её имя занимает метку запуска, повтор метки завершит блок здесь, до сборки.
  net=$(docker network create "$run")
  for part in server client; do
    if docker image inspect "$run-$part:local" >/dev/null 2>&1; then echo "тег $run-$part:local уже есть" >&2; exit 1; fi
    docker build -q -t "$run-$part:local" "$part" >/dev/null
    images+=("$run-$part:local")
  done
  start --name "$run-db" --network "$net" --tmpfs /var/lib/postgresql \
    -e POSTGRES_DB=surveys -e POSTGRES_USER=surveys -e POSTGRES_PASSWORD=smoke postgres:18-alpine
  db=$started
  wait_for "$db" docker exec "$db" pg_isready -U surveys -d surveys
  start --name "$run-server" --network "$net" \
    -e DB_URL="jdbc:postgresql://$run-db:5432/surveys" -e DB_USER=surveys -e DB_PASSWORD=smoke "$run-server:local"
  server=$started
  start --name "$run-web" --network "$net" -p 127.0.0.1::80 -e API_UPSTREAM="$run-server:8080" "$run-client:local"
  web=$started
  base="http://$(docker port "$web" 80/tcp | head -n 1)"
  wait_for "$server" curl -fsS --max-time 5 "$base/api/health"
  check "$base/" text/html '<div id="root">'
  check "$base/surveys" text/html '<div id="root">'
  check "$base/api/health" application/json '"status":"UP"'
  node scripts/smoke-auth.mjs "$base" "$run"
)
```

Последний шаг блока, `scripts/smoke-auth.mjs`, наполняет базу этого запуска начальными тестовыми данными
и проверяет вход через настоящее API за прокси клиента. Он регистрирует двух авторов с логинами
`author-a-<метка>` и `author-b-<метка>` и случайными паролями, у каждого свой набор
cookie. Перед изменяющими запросами скрипт берёт CSRF-токен из cookie `XSRF-TOKEN` и передаёт его в заголовке
`X-XSRF-TOKEN`, а запрос без заголовка должен получить 403. Для каждого автора проверяются `/me` без входа (401),
регистрация (201), вход (200), `/me` (200, свой id), выход (204), `/me` после выхода (401) и повторный вход.
Пароли и cookie не выводятся и не пишутся в файлы. Авторы попадают только в базу этого запуска в tmpfs
и исчезают вместе с её контейнером. Скрипт принимает только адрес на `127.0.0.1` или `localhost` и метку
вида `surveys-smoke-...`, чтобы случайный запуск не создал авторов в базе развёрнутой системы.
Блок печатает коммит, из которого собраны образы (с суффиксом `-dirty`, если есть незакоммиченные правки),
и в конце общий результат вместе с очисткой: `smoke: OK` или `smoke: FAILED`.

## Логин и API авторизации

Для входа и регистрации подходит обычный логин, например `Автор-7`. Символ `@` не обязателен.
Прежний адрес остаётся логином того же пользователя. Сервер убирает по краям пробелы, разделители
и форматирующие символы Unicode и приводит логин к нижнему регистру без учёта локали.
После нормализации логин должен быть непустым, без управляющих и форматирующих символов
и не длиннее 255 кодовых единиц UTF-16. Регистр при проверке уникальности не учитывается.

| Метод и путь | Тело запроса | Успех |
| --- | --- | --- |
| `POST /api/auth/register` | `{"login":"Автор-7","password":"example-pass"}` | 201, без автоматического входа |
| `POST /api/auth/login` | `{"login":"Автор-7","password":"example-pass"}` | 200, `{"id":1,"login":"автор-7"}` |
| `GET /api/auth/me` | — | 200, тот же объект пользователя |
| `POST /api/auth/logout` | — | 204 |

Перед POST получите cookie через `GET /api/auth/csrf` и передайте значение `XSRF-TOKEN` в заголовке
`X-XSRF-TOKEN`. Сохраняйте cookie между запросами. Ошибки содержат `code` и `message`. Занятый логин
даёт 409 `LOGIN_TAKEN`, неверные данные входа — 401 `BAD_CREDENTIALS`, ошибка валидации — 400
`VALIDATION_ERROR`. Формы используют метку «Логин», `name="login"`, `type="text"`, `autocomplete="username"`.
Клиент и сервер обновляйте вместе. Старый ключ запроса не поддерживается.

## Демонстрация опроса в Chromium

Нужны Node.js 24, JDK 21 и запущенный Docker с Linux-контейнерами. Один раз из корня репозитория
установите зависимости и браузер (в PowerShell доступны также `npm.cmd` и `npx.cmd`).

```powershell
npm ci
npm --prefix client ci
npx playwright install chromium
```

Перед защитой выполните первый прогон с доступом к сети для загрузки зависимостей Maven и образа PostgreSQL.

```powershell
npm run e2e         # автоматическая проверка без окна
npm run e2e:demo    # видимый Chromium с паузами на ключевых этапах
```

Каждая команда собирает клиент и сервер во временной папке, запускает отдельную PostgreSQL в Docker
и ждёт готовности приложения на свободных локальных портах. Настраивать переменные окружения не нужно.
Четыре последовательных теста показывают один опрос от регистрации автора до закрытия приёма ответов.
Участник отвечает в отдельной сессии с мобильным экраном. Тест проверяет статистику до и после
пробного ответа автора, запрет повторного прохождения и доступ после закрытия.

После прогона стенд удаляется. При ошибке команда возвращает ненулевой код.
В папке `e2e-results/<дата-время UTC>-<headless или demo>/` остаются снимки в `screenshots/`
и отчёт Playwright в `report/index.html`. Путь к отчёту выводится в терминале.

## Проверки

Из корня репозитория запустите одну из команд. Нужны Node.js 24 и npm, Python 3 для тестов
`scripts`, для сервера также JDK 21 и работающий Docker. В PowerShell можно использовать `npm.cmd` вместо `npm`.

```bash
npm run verify          # тесты scripts, затем сервер и клиент
npm run verify:scripts  # unittest сборщика метрик scripts/collect_metrics.py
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
