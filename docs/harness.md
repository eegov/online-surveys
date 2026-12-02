# Обвязка агента

Агенты: Codex и Claude Code, сессии открываются из корня репозитория. Обвязка здесь всё, что надето на готового агента,
чтобы он работал по правилам этого проекта: правила, хуки, скрипт для YouGile. За основу взята обвязка
другого учебного проекта автора и урезана под этот репозиторий (что не перенесено и почему, ниже).

## Подключение после клонирования

```powershell
npm install        # husky ставит git-хуки: commitlint и post-checkout
```

Хуки Claude Code (`.claude/settings.json`) подключаются сами при открытии проекта. Им нужны Node.js и Git Bash в `PATH`.

В Codex открой репозиторий `Project/`, проверь проектные хуки командой `/hooks` и одобри их, если клиент запросит разрешение. Файл `.codex/hooks.json` подключает SessionStart и PreToolUse к тем же скриптам. При старте SessionStart выводит текущую ветку и состояние карточки ONL.

Ключ API YouGile нужен один раз на машину. Его создаёт человек: для этого нужны логин и пароль YouGile,
агенту их не дают. Ключ кладётся в `~/.yougile/api-key`, вне репозитория, потому что репозиторий публичный.
Команды для Windows PowerShell 5.1:

```powershell
$net = (Get-Credential -Message 'Логин и пароль YouGile').GetNetworkCredential()
$auth = @{ login = $net.UserName; password = $net.Password }
$body = { [byte[]][Text.Encoding]::UTF8.GetBytes(($auth | ConvertTo-Json)) }
(Invoke-RestMethod -Method Post -Uri 'https://yougile.com/api-v2/auth/companies' -ContentType 'application/json; charset=utf-8' -Body ([byte[]](& $body))).content | Format-Table id, name
$auth.companyId = '<id компании из таблицы>'
$key = Invoke-RestMethod -Method Post -Uri 'https://yougile.com/api-v2/auth/keys' -ContentType 'application/json; charset=utf-8' -Body ([byte[]](& $body))
New-Item -ItemType Directory -Force "$HOME\.yougile" | Out-Null
[IO.File]::WriteAllText("$HOME\.yougile\api-key", $key.key)
```

## Из чего состоит

| Часть | Где лежит | Что делает | Почему так |
|---|---|---|---|
| Файл правил | `AGENTS.md` (Claude импортирует через `CLAUDE.md`) | Подкладывается в контекст на каждом ходу: что за проект, начало задачи, инварианты, ловушки, как проверить | Только то, что агент не узнает из кода, каждый запрет с причиной |
| Скрипт YouGile | `scripts/yougile.mjs` | `start ONL-N`: переносит карточку из бэклога в Work in Progress и запускает «Секундомер». `status ONL-N`: колонка и состояние секундомера | В MCP YouGile нет секундомера, поэтому REST API v2 (`PUT /api-v2/tasks/{id}`). Карточку ищет по колонкам доски ONL. Из In Review и Done назад не переносит. Без зависимостей, на встроенном `fetch` Node |
| Git-хук post-checkout | `.husky/post-checkout` | Если ветка `<тип>/ONL-N-*` только что создана, а карточка ещё в бэклоге, вызывает `start`. Иначе только печатает состояние карточки | Начало задачи в этом репозитории отмечено созданием ветки. Новую ветку хук узнаёт по reflog из одной записи `branch: Created from`. Так бывает и при первом переключении на ветку с origin и при возврате на ветку без коммитов, поэтому вторым условием служит колонка: карточку дальше бэклога хук не трогает и секундомер на паузе не перезапускает. Сбой (нет ключа, нет сети, нет node) печатается, но код checkout не портит. Работает и для человека, и для агента |
| Хук SessionStart | `.claude/hooks/session-start.js` | В начале сессии показывает ветку, незакоммиченные правки и состояние карточки YouGile текущей ветки | Инструкция «прочитай состояние» срабатывает редко, хук всегда. Так видно, если секундомер не запустился |
| Хук PreToolUse | `.claude/hooks/guard.js` | Блокирует `docker compose down -v`, удаление volumes, force push, `reset --hard`, `git clean -f`; отключение git-хуков командой (`--no-verify` и его сокращения, `commit -n`, `HUSKY=0`, запись `core.hooksPath`, `git -c core.hooksPath`, переменные `GIT_CONFIG_*`); команды с `.env` и с `~/.yougile/`; правку `.env`, ключа и миграций Flyway `V*`, уже влитых в `dev` или `origin/dev` (через Edit и Write и через запись в оболочке; чтение и `git restore` проходят) | Необратимые действия закрываются кодом, а не текстом. Агент получает причину отказа и что делать вместо этого. Guard ловит ошибки агента по явному тексту команды, от намеренного обхода (`bash -c`, имя файла по частям) не защищает. Сами файлы хуков (`.husky/`) он не охраняет |
| Права | `.claude/settings.json` → `permissions` | Разрешает без подтверждения `git status/diff/log` и `node scripts/yougile.mjs`, запрещает инструментам Read и Edit `.env` и `~/.yougile/` | Встроенный механизм дешевле своего кода. Read не проходит через guard, его держит только этот запрет |

## Что сознательно не перенесено
- OpenSpec и цикл «propose → apply → archive»: требования здесь живут в карточках YouGile, процесс задан в `CONTRIBUTING.md`.
- Правила `git merge --no-ff` и git-хуки `pre-merge-commit`, `pre-rebase`: слияние идёт на GitHub через PR (squash),
  проверки держат rulesets и Actions. Локальный `git merge origin/dev` для обновления ветки разрешён.
- Свой субагент-ревьюер со списком вопросов: ревью идёт в PR, критерии готовности записаны в карточке.

## Закрытие задачи

Порядок и команды приведены в разделе «Закрытие карточки и учёт ЛР8» в `AGENTS.md`. Источник оценок `scripts/lr3-hours.json` — 39 работ из календарного плана ЛР3, всего 104,5 ч. План стикера YouGile сохраняется отдельно. Команда `prepare-close` безопасна и при уже остановленном секундомере. В `close` числовое значение означает полный итог, подтверждённый пользователем; `full-timer` означает, что весь объём работы был измерен.

## Как убедиться, что обвязка работает
```powershell
node scripts/yougile.mjs status ONL-49                                       # строка с колонкой и секундомером
'{"tool_name":"Bash","tool_input":{"command":"docker compose down -v"}}' | node .claude/hooks/guard.js        # exit 2
'{"tool_name":"Bash","tool_input":{"command":"git commit --no-verify -m x"}}' | node .claude/hooks/guard.js   # exit 2
'{"tool_name":"Bash","tool_input":{"command":"cat ~/.yougile/api-key"}}' | node .claude/hooks/guard.js        # exit 2
'{"tool_name":"Bash","tool_input":{"command":"node scripts/yougile.mjs status ONL-49"}}' | node .claude/hooks/guard.js   # exit 0
```
Код выхода в PowerShell: `$LASTEXITCODE`. Запуск секундомера на новой ветке проверяется историей карточки
в YouGile: событие «Секундомер» с `running: true` и перенос в Work in Progress.
