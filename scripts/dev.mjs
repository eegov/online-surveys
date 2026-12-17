// Запуск всей системы для разработки одной командой: npm run dev (из корня репозитория).
// PostgreSQL поднимается в Docker, затем сервер и клиент работают в этом окне, их строки помечены префиксами.
// Ctrl+C останавливает сервер и клиент; контейнер базы остаётся (остановка: docker compose down).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';

// Команда передаётся одной строкой через оболочку: на Windows npm и mvnw являются .cmd, и их запускает только cmd.exe.
function runOnce(title, command, cwd) {
  console.log(`[dev] ${title}`);
  const result = spawnSync(command, { cwd, stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    console.error(`[dev] не удалось: ${title}`);
    process.exit(result.status ?? 1);
  }
}

// Не принимаем ответ уже запущенного сервера за готовность нового.
const portCheck = createServer();
await new Promise((resolve) => {
  portCheck.once('error', (error) => {
    console.error('[dev] порт 8080 недоступен:', error.message);
    process.exit(1);
  });
  portCheck.listen(8080, () => portCheck.close(resolve));
});

runOnce('PostgreSQL в Docker (docker compose up -d --wait)', 'docker compose up -d --wait', root);

const clientDir = join(root, 'client');
if (!existsSync(join(clientDir, 'node_modules'))) {
  runOnce('зависимости клиента (npm install)', 'npm install', clientDir);
}

const children = [];

function start(name, command, cwd) {
  const child = spawn(command, { cwd, shell: true });
  const prefix = (line) => `[${name}] ${line}`;
  for (const stream of [child.stdout, child.stderr]) {
    let rest = '';
    stream.on('data', (chunk) => {
      const lines = (rest + chunk.toString()).split(/\r?\n/);
      rest = lines.pop();
      for (const line of lines) console.log(prefix(line));
    });
  }
  child.on('exit', (code) => {
    console.log(prefix(`завершился с кодом ${code}`));
    stopAll(code ?? 0);
  });
  children.push(child);
}

let stopping = false;
function stopAll(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode !== null) continue;
    if (isWindows) {
      // Через cmd.exe дочерние java и node останавливаются только всем деревом.
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  }
  process.exit(code);
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));

const serverDir = join(root, 'server');
// Полный путь в кавычках: cmd.exe может не искать программы в текущей папке, а путь проекта бывает с пробелами.
const mvnw = join(serverDir, isWindows ? 'mvnw.cmd' : 'mvnw');
start('server', `"${mvnw}" spring-boot:run`, serverDir);
// Vite сразу открывает доступ к странице, которая запрашивает /api/auth/me.
// Дожидаемся ответа Spring, чтобы запуск JVM не выглядел как ошибка сессии.
async function waitForServer() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://localhost:8080/api/health', {
        signal: AbortSignal.timeout(3000),
      });
      const health = await response.json();
      if (response.status === 200 && health.status === 'UP') return true;
      if (response.status === 503 && health.status === 'DOWN') return true;
    } catch {
      // До открытия порта соединение отклоняется.
    }
    await delay(500);
  }
  return false;
}

console.log('[dev] ждём ответа сервера перед запуском клиента…');
if (!(await waitForServer())) {
  console.error('[dev] сервер не ответил на /api/health за две минуты');
  stopAll(1);
}
start('client', 'npm run dev', clientDir);
console.log('[dev] сервер: http://localhost:8080, клиент: http://localhost:5173 (Ctrl+C для остановки)');
