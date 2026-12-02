// Хук SessionStart. Всё, что скрипт печатает, Claude Code добавляет в контекст в начале сессии.
// Зачем: агент сразу видит ветку, незакоммиченные правки и состояние карточки YouGile
// и не работает по устаревшей картине. Инструкция «прочитай состояние» срабатывает редко, хук всегда.
// На node, а не на bash: node нужен проекту и так (husky, клиент).
const { execFileSync } = require('node:child_process');
const path = require('node:path');

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
  } catch {
    return null;
  }
}

const root = process.env.CLAUDE_PROJECT_DIR || git(['rev-parse', '--show-toplevel']);
if (!root) process.exit(0);

const branch = git(['branch', '--show-current'], root);
// Не репозиторий или нет git: печатать нечего.
if (branch === null) process.exit(0);
console.log(`Текущая ветка: ${branch}`);
if (branch === 'master' || branch === 'dev') {
  console.log('ВНИМАНИЕ: работа идёт в ветке задачи: git switch -c <feature|fix|chore>/ONL-<N>-<описание> dev');
}

console.log('Незакоммиченные изменения:');
console.log((git(['status', '--short'], root) || '').split('\n').slice(0, 20).join('\n'));

// Карточка задачи: в нескольких задачах её забыли перенести и не запустили секундомер.
// Ошибку скрипта (нет ключа, нет сети) тоже печатаем: агент должен её увидеть.
const number = /^(?:feature|fix|chore)\/(ONL-\d+)(?:-|$)/.exec(branch)?.[1];
if (number) {
  let status;
  try {
    status = execFileSync('node', [path.join(root, 'scripts', 'yougile.mjs'), 'status', number],
      { cwd: root, encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
  } catch (error) {
    status = `${error.stdout || ''}${error.stderr || ''}`.trimEnd() || `YouGile: состояние ${number} не получено`;
  }
  console.log(status);
  if (!status.includes('Work in Progress, секундомер идёт')) {
    console.log(`Если работа над ${number} продолжается: node scripts/yougile.mjs start ${number}`);
  }
}
