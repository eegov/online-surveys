// Хук PreToolUse: Claude Code запускает его перед каждым вызовом Bash, PowerShell, Edit, Write, MultiEdit.
// На вход (stdin) приходит JSON вызова: { tool_name, tool_input: { command | file_path, ... } }.
// Ответ кодом выхода: 0 разрешает вызов, 2 запрещает. Текст из stderr агент получает как причину отказа
// и может исправить действие. Правила здесь про необратимые действия: их нельзя доверять тексту в CLAUDE.md.
// Guard ловит ошибки агента по явному тексту команды, от намеренного обхода (bash -c, имя файла по частям) не защищает.
// Основа взята из обвязки другого проекта (DCaA), правила под этот репозиторий описаны в docs/harness.md.
const { execFileSync } = require('node:child_process');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');

// В PowerShell 5.1 с $OutputEncoding = UTF-8 строка приходит с BOM.
const call = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
function gitRoot(dir) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return dir;
  }
}
const projectDir = process.env.CLAUDE_PROJECT_DIR || gitRoot(call.cwd || process.cwd());
const MIGRATION_DIR = 'server/src/main/resources/db/migration/';

const FOR_CODEX = process.argv.includes('--codex');

function deny(reason) {
  const message = `Заблокировано хуком .claude/hooks/guard.js: ${reason}`;
  if (FOR_CODEX) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: message } }));
    process.exit(0);
  }
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

// Версионные миграции Flyway (V<N>__*.sql), которые уже есть в dev. Flyway хранит checksum каждой
// применённой миграции и после её правки не запускает приложение на любой БД, где она уже прошла.
// Повторяемые R__*.sql Flyway перезапускает при изменении, их править можно.
// dev сливается на GitHub, поэтому смотрим и origin/dev: локальная dev может отставать.
function migrationsInDev() {
  const files = new Set();
  for (const ref of ['dev', 'origin/dev']) {
    try {
      execFileSync('git', ['ls-tree', '-r', '--name-only', ref, '--', MIGRATION_DIR],
        { cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\n').filter((f) => /^V[^/]*$/.test(path.posix.basename(f))).forEach((f) => files.add(f));
    } catch {
      // Ветки нет (свежий клон без dev): проверять нечего.
    }
  }
  return [...files];
}

// Шаблоны команд привязаны к началу команды (после ; & | ( { или перевода строки), чтобы не срабатывать
// на тот же текст внутри grep, echo или commit -m. ARGS: аргументы до конца этой команды.
const START = String.raw`(?:^|[;&|({\n]\s*)(?:\w+=\S*\s+)*`;
const GIT = START + String.raw`git(?:\.exe)?(?:\s+-[cC]\s+\S+)*\s+`;
const ARGS = String.raw`[^;&|\n]*`;

// Опасные команды: [шаблон, причина и что делать вместо этого].
const DANGEROUS_COMMANDS = [
  [new RegExp(START + String.raw`docker(?:-compose|\s+compose)\b${ARGS}\sdown\b${ARGS}\s(?:-v|--volumes)\b`),
    'down -v удаляет volume с данными БД. Останови без -v: docker compose down'],
  [new RegExp(START + String.raw`docker\s+(?:volume\s+(?:rm|prune)|system\s+prune)\b`),
    'удаление volumes стирает данные БД. Попроси пользователя сделать это вручную'],
  [new RegExp(GIT + String.raw`push\b${ARGS}\s(?:--force\S*|-f|\+\S+)(?=\s|$)`),
    'force push переписывает общую историю. Делай новый коммит поверх'],
  [new RegExp(GIT + String.raw`reset\b${ARGS}\s--hard\b`),
    'reset --hard без возврата теряет незакоммиченную работу. Используй git stash'],
  [new RegExp(GIT + String.raw`clean\b${ARGS}\s(?:-\w*f\w*|--force)\b`),
    'git clean удаляет неотслеживаемые файлы без возврата'],
  // Git-хуки (.husky/) проверяют сообщение коммита и запускают секундомер задачи. Их отключение снимает всё сразу.
  // git принимает сокращение опции, поэтому ловим и --no-veri, и --no-v.
  [new RegExp(GIT + String.raw`[\w-]+\b${ARGS}\s--no-v(?:e(?:r(?:i(?:f(?:y)?)?)?)?)?(?=\s|$)`),
    '--no-verify пропускает git-хуки проекта. Прочитай сообщение хука и исправь причину отказа'],
  [new RegExp(GIT + String.raw`commit\b${ARGS}\s-[a-zA-Z]*n[a-zA-Z]*(?=\s|$)`),
    'git commit -n пропускает git-хуки проекта. Прочитай сообщение хука и исправь причину отказа'],
  [/\bHUSKY\s*=\s*['"]?0\b/,
    'HUSKY=0 отключает git-хуки проекта. Запусти команду без него'],
  [/\bGIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)\s*=/i,
    'переменные GIT_CONFIG_* задают настройки git в обход git config и могут отключить хуки проекта. Запусти команду без них'],
  [new RegExp(START + String.raw`git(?:\.exe)?\s+(?:-[cC]\s+\S+\s+)*-c\s+core\.hookspath=`, 'i'),
    '-c core.hooksPath в команде отключает git-хуки проекта. Запусти команду без -c'],
  // Чтение (git config core.hooksPath) проходит, запись и удаление нет.
  // Разделитель перед значением или операцией не должен захватывать следующую команду после LF или CRLF.
  [new RegExp(GIT + String.raw`config\b(?=${ARGS}\bcore\.hookspath\b)(?=${ARGS}(?:[^\S\r\n]--(?:unset|unset-all|add|replace-all|edit)\b|[^\S\r\n](?:set|unset|edit)\s|\bcore\.hookspath[^\S\r\n]+[^\s;&|]))`, 'i'),
    'core.hooksPath определяет, сработают ли git-хуки проекта, агент его не меняет. Если настройка неверна, скажи пользователю'],
];

// .env: блокируется любое упоминание файла в команде, кроме .env.example (запрет по умолчанию:
// читателей слишком много, от cat до node -e). Ключ API YouGile в ~/.yougile/ так же: его читает
// только scripts/yougile.mjs, в выводе агента и в истории сессии ключу делать нечего.
const ENV_FILE = /(?<![\w.-])\.env(?![\w.-])/;
const YOUGILE_KEY_DIR = /(?<![\w.-])\.yougile(?:[\\/]|$|['"\s])/i;

// Сообщение -m/--message у git commit, tag и merge ничего не выполняет, поэтому правила его не видят.
// Срезаются только формы без подстановки команд: '...', "..." без $( ` и \ и heredoc с разделителем
// в кавычках в "$(cat <<'EOF' ... EOF)", так коммитит Claude Code.
const GIT_MESSAGE = new RegExp(String.raw`(${GIT}(?:commit|tag|merge)\b[^;&|\n]*?)\s(?:-m|--message)(?:\s+|=)`
  + String.raw`(?:'[^']*'|"(?:[^"$\x60\\]|\$(?!\())*"|"\$\(cat\s+<<-?\s*'(\w+)'[ \t]*\n[\s\S]*?\n[ \t]*\2[ \t]*\n\s*\)")`);

function withoutGitMessages(command) {
  let previous;
  do {
    previous = command;
    command = command.replace(GIT_MESSAGE, '$1 ');
  } while (command !== previous);
  return command;
}

const HARMLESS_REDIRECT = /\d?>>?\s*(?:&\d|\/dev\/null|\$null|nul\b)/gi;

// Влитые миграции через оболочку. Часть команды (между ; && || & и переводом строки) «касается» их,
// если упоминает имя влитой миграции, каталог migration целиком или глоб в нём, а после cd в migration
// ещё и глоб. Такая часть и все следующие за ней звенья конвейера | (в PowerShell по конвейеру идут
// сами файлы: Get-ChildItem | Remove-Item) должны начинаться с команды, которая не меняет файлы,
// и не содержать перенаправления, подстановки $( ) или --output. Запрет по умолчанию: способов записать
// файл (sed -i, tee, Set-Content, Out-File, mv, cp, python -c...) больше, чем способов его прочитать.
// Цена: sed -n, awk и bash -c с таким путём тоже не пройдут. Новая миграция ветки (её нет в dev) не касается.
const KEEPS_FILES = new Set(['cat', 'type', 'get-content', 'gc', 'head', 'tail', 'less', 'more', 'grep', 'egrep',
  'fgrep', 'rg', 'findstr', 'select-string', 'sls', 'wc', 'diff', 'ls', 'dir', 'get-childitem', 'gci',
  'get-item', 'test-path', 'find', 'sort', 'sort-object', 'uniq', 'cut', 'nl', 'select-object', 'where-object',
  'measure-object', 'format-table', 'format-list', 'out-string', 'cd', 'set-location', 'sl', 'pushd', 'popd',
  'echo', 'write-output']);
const GIT_KEEPS_FILES = new Set(['diff', 'log', 'show', 'blame', 'status', 'grep', 'ls-files', 'ls-tree',
  'cat-file', 'add', 'commit']);
const MIGRATION_WHOLE = /db[\\/]+migration(?:[\\/]+(?:[^\s'"]*[*?[][^\s'"]*)?)?(?=$|[\s'")])/i;
const MIGRATION_ANY = /db[\\/]+migration/i;
const GLOB = /(?:^|\s)(?!-)\S*[*?[]/;

function words(part) {
  return part.trim().replace(/^[({!\s]+/, '').replace(/^(?:\w+=\S*\s+)+/, '').split(/\s+/);
}

function keepsFiles(part) {
  if (/>|\$\(|\x60|--output\b/.test(part)) return false;
  const w = words(part);
  const program = w[0].toLowerCase().replace(/\.exe$/, '');
  if (program === '') return true;
  if (program === 'find') return !/\s-(?:delete|exec\w*|ok\w*|fprint\w*|fls)\b/.test(part);
  if (program !== 'git') return KEEPS_FILES.has(program);
  let i = 1;
  while (/^-[cC]$/.test(w[i])) i += 2;
  // Возврат файла к закоммиченному виду ничего не ломает, взять его из другой ветки нельзя.
  if (w[i] === 'restore') return !/\s(?:-s|--source)\b/.test(part);
  if (w[i] === 'checkout') return w[i + 1] === '--' || (w[i + 1] === 'HEAD' && w[i + 2] === '--');
  return GIT_KEEPS_FILES.has(w[i]);
}

function changesMergedMigrations(command, mergedNames) {
  let inMigrationDir = false;
  for (const chain of command.split(/&&|\|\||[;&\n]/)) {
    const parts = chain.split('|');
    const first = parts.findIndex((part) => mergedNames.some((n) => part.includes(n))
      || MIGRATION_WHOLE.test(part) || (inMigrationDir && GLOB.test(part)));
    if (first !== -1 && !parts.slice(first).every(keepsFiles)) return true;
    const w = words(parts[0]);
    if (/^(?:cd|set-location|sl|pushd)$/i.test(w[0]) && MIGRATION_ANY.test(parts[0])) inMigrationDir = true;
  }
  return false;
}

if (call.tool_name === 'Bash' || call.tool_name === 'PowerShell') {
  // Сообщение коммита и перенаправления в никуда (2>&1, >/dev/null, 2>$null) ничего не выполняют и не пишут.
  const command = withoutGitMessages(call.tool_input.command || '').replace(HARMLESS_REDIRECT, ' ');
  for (const [pattern, reason] of DANGEROUS_COMMANDS) {
    if (pattern.test(command)) deny(reason);
  }
  if (ENV_FILE.test(command)) {
    deny('в .env лежат локальные пароли, агент их не читает');
  }
  if (YOUGILE_KEY_DIR.test(command)) {
    deny('в ~/.yougile/ лежит ключ API YouGile, агент его не читает и не меняет. Работа с YouGile: node scripts/yougile.mjs');
  }
  // Имя без каталога ловит запись по короткому имени после cd. git вызывается, только если команда
  // похожа на работу с миграциями.
  if (MIGRATION_ANY.test(command) || /\.sql\b/i.test(command)) {
    const mergedNames = migrationsInDev().map((f) => path.posix.basename(f));
    if (changesMergedMigrations(command, mergedNames)) {
      deny('команда меняет файлы и упоминает влитую миграцию Flyway, каталог migration целиком или глоб в нём. '
        + 'Checksum влитой миграции уже записан в БД, после правки приложение не стартует. '
        + 'Читать можно: cat, Get-Content, grep, ls, find, git diff/log/show; вернуть файл к закоммиченному: git restore. '
        + 'Изменение схемы делай новой миграцией V<следующий номер>__<описание>.sql инструментом Write');
    }
  }
  process.exit(0);
}


// Windows не различает регистр в путях и срезает точки и пробелы в конце имени: .ENV и ".env." это тот же .env.
const normalize = (p) => p.split(path.sep).join('/').replace(/[. ]+$/, '').toLowerCase();
// Путь считается от корня того checkout, где лежит файл: worktree в .claude/worktrees/ лежат внутри
// основной папки, и от её корня миграция worktree выглядела бы как .claude/worktrees/<имя>/server/...
// Новый файл ещё не существует, поэтому корень ищется от ближайшей существующей папки.
// Файл вне этого репозитория guard не касается.
function gitCommonDir(dir) {
  try {
    return path.resolve(dir, execFileSync('git', ['rev-parse', '--git-common-dir'],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    return null;
  }
}
function checkoutRoot(target) {
  let dir = path.dirname(target);
  while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const common = gitCommonDir(dir);
  const projectCommon = gitCommonDir(projectDir);
  if (!common || !projectCommon || path.relative(common, projectCommon) !== '') return null;
  return gitRoot(dir);
}
function checkFile(file) {
  if (/(?:^|\/)\.yougile\//.test(normalize(path.resolve(file)))) {
    deny('в ~/.yougile/ лежит ключ API YouGile, агент его не читает и не меняет');
  }

  const root = checkoutRoot(path.resolve(file));
  if (root) {
    const relative = normalize(path.relative(root, path.resolve(file)));
    // Правку .env запрещает ещё и deny в .claude/settings.json.
    if (relative === '.env') {
      deny('в .env лежат локальные пароли, агент их не меняет');
    }
    const merged = relative.startsWith(MIGRATION_DIR) && migrationsInDev().find((f) => normalize(f) === relative);
    if (merged) {
      deny(`${merged} уже влита в dev и могла быть применена. Создай новую миграцию V<следующий номер>__<описание>.sql`);
    }
  }
}
function fromMsys(p) {
  return process.platform === 'win32' && /^\/[a-z]\//i.test(p) ? `${p[1]}:${p.slice(2)}` : p;
}
const files = call.tool_name === 'apply_patch'
  ? [...(call.tool_input.command || '').matchAll(/^\s*\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm)]
    .map((m) => path.resolve(call.cwd || process.cwd(), fromMsys(m[1])))
  : [fromMsys(call.tool_input.file_path || '')];
for (const file of files) if (file) checkFile(file);
