// Карточка задачи в YouGile: перенос в Work in Progress и секундомер.
// Зачем: в начале задачи карточку надо перенести и запустить «Секундомер», а правило в тексте забывается.
// MCP YouGile карточку переносит, но секундомера в нём нет, поэтому скрипт работает через REST API v2
// (https://ru.yougile.com/api-v2, PUT /api-v2/tasks/{id} с полями columnId и stopwatch).
//
//   node scripts/yougile.mjs start ONL-12          перенести из бэклога и запустить секундомер
//   node scripts/yougile.mjs status ONL-12         колонка и состояние секундомера, одной строкой
//   node scripts/yougile.mjs git-hook <prev> <new> <flag>   вызывает .husky/post-checkout
//
// Ключ API лежит в ~/.yougile/api-key (как получить: docs/harness.md). В репозитории ключа нет:
// репозиторий публичный. Переменную окружения не используем: её содержимое легко напечатать командой.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

const API = 'https://yougile.com/api-v2';
const KEY_FILE = path.join(homedir(), '.yougile', 'api-key');
// Колонки доски «Доска задач» проекта ONL.
const COLUMNS = {
  'd27abc5b-8c1d-43eb-9a1c-80e0be0d5218': 'Product Backlog',
  'ae67ce20-a539-428e-8f5e-0d0f6d6b355f': 'Sprint Backlog',
  '4df12663-5066-4174-ac7d-a6badef8e466': 'Work in Progress',
  '697f272a-e37a-48ea-a749-c3d14304958c': 'In Review',
  'da01cd86-557b-4b58-acd6-ba4462c52b24': 'Done',
};
const WORK_IN_PROGRESS = '4df12663-5066-4174-ac7d-a6badef8e466';
const BACKLOG = new Set(['d27abc5b-8c1d-43eb-9a1c-80e0be0d5218', 'ae67ce20-a539-428e-8f5e-0d0f6d6b355f']);
const TASK_BRANCH = /^(?:feature|fix|chore)\/(ONL-\d+)(?:-|$)/;

function apiKey() {
  try {
    // trim() срезает и перевод строки, и BOM.
    return readFileSync(KEY_FILE, 'utf8').trim();
  } catch {
    throw new Error(`нет ключа API YouGile: файла ${KEY_FILE}. Как получить: docs/harness.md`);
  }
}

async function request(method, resource, body) {
  const key = apiKey();
  let response;
  try {
    response = await fetch(`${API}${resource}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    throw new Error(`YouGile не ответил (${error.cause?.code || error.name}). Сеть здесь только через VPN: проверь, что он включён`);
  }
  if (!response.ok) {
    throw new Error(`YouGile ответил ${response.status} на ${method} ${resource}: ${(await response.text()).slice(0, 200)}`);
  }
  return response.json();
}

// /tasks/{id} принимает UUID. Вложенные работы ЛР3 перечислены в subtasks родительских карточек.
async function findTask(number) {
  const children = new Set();
  for (const columnId of Object.keys(COLUMNS)) {
    const page = await request('GET', `/task-list?columnId=${columnId}&limit=1000`);
    const task = page.content.find((t) => t.idTaskProject === number);
    if (task) return task;
    for (const parent of page.content) {
      for (const id of parent.subtasks || []) children.add(id);
    }
  }
  for (const id of children) {
    const child = await request('GET', `/tasks/${id}`);
    if (child.idTaskProject === number) return child;
  }
  throw new Error(`задача ${number} не найдена на доске ONL`);
}

function describe(task) {
  const column = COLUMNS[task.columnId] || (task.columnId ? 'колонка не с доски ONL' : 'без отдельной колонки');
  const stopwatch = task.stopwatch?.running ? 'секундомер идёт' : 'секундомер не идёт';
  return `${task.idTaskProject} «${task.title}»: ${column}, ${stopwatch}`;
}

// start вызывают явно, когда работа над задачей началась или продолжилась: секундомер запускается
// в любой колонке. Переносится карточка только вперёд из бэклога: из In Review и Done назад не тянем.
async function start(task) {
  const update = {};
  if (BACKLOG.has(task.columnId)) update.columnId = WORK_IN_PROGRESS;
  if (!task.stopwatch?.running) update.stopwatch = { running: true };
  if (Object.keys(update).length === 0) {
    console.log(`YouGile: ${describe(task)}`);
    return;
  }
  await request('PUT', `/tasks/${task.id}`, update);
  let after;
  try {
    after = await request('GET', `/tasks/${task.id}`);
  } catch (error) {
    console.log(`YouGile: ${task.idTaskProject} обновлён (${Object.keys(update).join(', ')}), но проверить не удалось: ${error.message}`);
    return;
  }
  console.log(`YouGile: ${describe(after)}`);
  if (!after.stopwatch?.running) console.log('YouGile: секундомер не запустился, скажи об этом пользователю');
}

const DONE = 'da01cd86-557b-4b58-acd6-ba4462c52b24';
const lr3 = JSON.parse(readFileSync(new URL('./lr3-hours.json', import.meta.url), 'utf8'));

async function prepareClose(task) {
  const resource = `/tasks/${task.id}`;
  if (task.stopwatch?.running) await request('PUT', resource, { stopwatch: { running: false } });
  const current = await request('GET', resource);
  if (current.stopwatch?.running) throw new Error('не удалось остановить секундомер');
  const seconds = current.stopwatch?.seconds;
  const work = current.timeTracking?.work;
  const plan = lr3[current.idTaskProject];
  console.log(`${describe(current)}; секундомер: ${seconds == null ? 'нет данных' : seconds + ' с'}; `
    + `факт YouGile: ${work == null ? 'нет записи' : work + ' ч'}; ЛР3: ${plan == null ? 'вне плана' : plan + ' ч'}`);
}

async function closeTask(task, args) {
  const lock = path.join(tmpdir(), `yougile-close-${task.id}.lock`);
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`закрытие уже начато. После аварийного выхода проверь карточку и блокировку ${lock}`);
  }
  try {
    await recordClosure(task, args);
  } finally {
    rmdirSync(lock);
  }
}

async function recordClosure(task, args) {
  const resource = `/tasks/${task.id}`;
  const current = await request('GET', resource);
  if (current.stopwatch?.running) throw new Error('сначала выполни prepare-close и проверь полноту замера');
  const [source, reason] = args;
  const fromTimer = source === 'full-timer';
  if (args.length !== 2 || !reason.trim() || (!fromTimer && !/^\d+(?:[.,]\d+)?$/.test(source))) {
    throw new Error('close ONL-N full-timer|<подтверждённые часы> "причина отклонения"');
  }
  const hours = fromTimer ? Number(((current.stopwatch?.seconds ?? 0) / 3600).toFixed(4))
    : Number(source.replace(',', '.'));
  if (!Number.isFinite(hours) || hours < 0 || (fromTimer && !hours)) throw new Error('уточни полное время у пользователя');
  if (fromTimer && current.timeTracking?.work > hours) throw new Error('ранее записанный факт больше замера; уточни полный итог');
  const plan = lr3[current.idTaskProject];
  const comparison = plan === undefined ? 'В исходном плане ЛР3 задачи нет.'
    : `План ЛР3: ${plan} ч. Отклонение (факт − план): ${Number((hours - plan).toFixed(4))} ч.`;
  const escaped = reason.trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const note = `Учёт ЛР8. Факт: ${hours} ч (${fromTimer ? 'полный замер' : 'со слов пользователя'}). ${comparison} ${escaped}`;
  const block = `<p>${note}</p>`;
  const hasResult = t => t.completed && t.columnId === DONE && !t.stopwatch?.running
    && t.timeTracking?.work === hours && t.description?.includes(block);
  if (!hasResult(current)) {
    if (current.completed || current.columnId === DONE) throw new Error('карточка уже закрыта с другими данными; проверь её отдельно');
    const description = (current.description || '').replace(/<p>Учёт ЛР8\. Факт: [^<]*<\/p>/g, '') + block;
    await request('PUT', resource, {
      columnId: DONE, completed: true, description, stopwatch: { running: false },
      timeTracking: { plan: current.timeTracking?.plan, work: hours },
    });
    const after = await request('GET', resource);
    if (!hasResult(after) || (current.timeTracking?.plan != null && current.timeTracking.plan !== after.timeTracking?.plan)) {
      throw new Error('результат записи не подтверждён: проверь карточку перед повтором');
    }
  }
  console.log(`${current.idTaskProject}: Done, факт ${hours} ч. ${comparison}`);
}

function git(...args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

// post-checkout вызывается на любой checkout. Действуем, только если ветка задачи только что создана
// (в её reflog одна запись «branch: Created from ...») и карточка ещё в бэклоге: это и есть начало задачи.
// Если карточка уже дальше (ветка взята с origin, возврат на ветку без коммитов, задача на ревью),
// хук только печатает состояние: секундомер, поставленный на паузу, он не перезапускает.
async function gitHook(flag) {
  if (flag !== '1') return;
  const branch = git('branch', '--show-current');
  const number = TASK_BRANCH.exec(branch)?.[1];
  if (!number) return;
  const reflog = git('reflog', 'show', '--format=%gs', '-n', '2', `refs/heads/${branch}`).split('\n');
  if (reflog.length !== 1 || !reflog[0].startsWith('branch: Created from')) return;
  try {
    const task = await findTask(number);
    if (BACKLOG.has(task.columnId)) {
      await start(task);
    } else {
      console.log(`YouGile: ${describe(task)}`);
      if (!task.stopwatch?.running) console.log(`Если работа над ${number} начинается: node scripts/yougile.mjs start ${number}`);
    }
  } catch (error) {
    console.error(`YouGile НЕ обновлён: ${error.message}`);
    console.error(`Запусти вручную, когда причина устранена: node scripts/yougile.mjs start ${number}`);
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === 'git-hook') {
  // Сбой git-хука не должен ломать checkout: сообщения достаточно.
  await gitHook(args[2]).catch((error) => console.error(`YouGile: хук упал: ${error.message}`));
} else if (['start', 'status', 'prepare-close', 'close'].includes(command) && /^ONL-\d+$/.test(args[0])) {
  try {
    const task = await findTask(args[0]);
    if (command === 'start') await start(task);
    else if (command === 'prepare-close') await prepareClose(task);
    else if (command === 'close') await closeTask(task, args.slice(1));
    else console.log(`YouGile: ${describe(task)}`);
  } catch (error) {
    console.error(command === 'start' ? `YouGile НЕ обновлён: ${error.message}` : `YouGile ${command} ${args[0]}: ${error.message}`);
    process.exit(1);
  }
} else {
  console.error('Использование: node scripts/yougile.mjs start|status|prepare-close|close ONL-<N>');
  process.exit(2);
}
