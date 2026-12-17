import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const host = '127.0.0.1';
const demo = process.argv.includes('--demo');
const stamp = new Date().toISOString().replaceAll(':', '-');
const run = resolve('e2e-results', stamp + (demo ? '-demo' : '-headless'));
const temp = mkdtempSync(join(tmpdir(), 'surveys-e2e-'));
const client = resolve('client');
const server = join(temp, 'server');
const windows = process.platform === 'win32';
const docker = (args, env = process.env) =>
  execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, env }).trim();

// Node.js 24 освобождает ресурсы в обратном порядке даже при ошибке одного из шагов.
const resources = new AsyncDisposableStack();
resources.defer(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5 }));
let tests;
const stop = new AbortController();
function interrupt() {
  stop.abort();
  tests?.kill();
}
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

async function build() {
  console.log('Сборка сервера и клиента…');
  mkdirSync(server);
  for (const file of ['pom.xml', 'mvnw', 'mvnw.cmd', '.mvn', 'src/main']) {
    cpSync(join('server', file), join(server, file), { recursive: true });
  }
  const args = ['-q', '-B', '-Dmaven.test.skip=true', 'package'];
  execFileSync(
    windows ? 'cmd.exe' : 'sh',
    windows ? ['/d', '/c', 'mvnw.cmd', ...args] : ['./mvnw', ...args],
    { cwd: server, stdio: 'inherit', windowsHide: true },
  );
  const requireClient = createRequire(join(client, 'package.json'));
  const vite = await import(pathToFileURL(requireClient.resolve('vite')));
  const { default: react } = await import(
    pathToFileURL(requireClient.resolve('@vitejs/plugin-react'))
  );
  const config = {
    plugins: [react()],
    envDir: false,
    root: client,
    configFile: false,
    logLevel: 'warn',
    build: { outDir: join(temp, 'dist'), emptyOutDir: true },
  };
  await vite.build(config);
  return async (api) =>
    vite.preview({
      ...config,
      preview: { host, port: 0, strictPort: true, proxy: { '/api': api } },
    });
}

async function database(password) {
  console.log('Запуск временной PostgreSQL…');
  const container = docker(
    [
      'run',
      '--detach',
      '--rm',
      '--publish',
      host + '::5432',
      '--env',
      'POSTGRES_PASSWORD',
      '--tmpfs',
      '/var/lib/postgresql',
      'postgres:18-alpine',
    ],
    { ...process.env, POSTGRES_PASSWORD: password },
  );
  resources.defer(() => docker(['rm', '--force', container]));
  const address = docker(['port', container, '5432/tcp']);
  if (!/^127\.0\.0\.1:\d+$/.test(address)) throw Error('Нет локального порта PostgreSQL');
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    stop.signal.throwIfAborted();
    try {
      docker(['exec', container, 'pg_isready', '-h', host, '-U', 'postgres', '-q']);
      return 'jdbc:postgresql://' + address + '/postgres';
    } catch {
      await delay(500);
    }
  }
  throw Error('PostgreSQL не готова за 90 с');
}

async function startServer(url, password) {
  const executable = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, 'bin', windows ? 'java.exe' : 'java')
    : 'java';
  const java = spawn(
    executable,
    [
      '-jar',
      'target/survey-server.jar',
      '--server.address=' + host,
      '--server.port=0',
      '--spring.profiles.active=prod',
      '--spring.output.ansi.enabled=never',
    ],
    {
      cwd: server,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: temp,
        TMP: temp,
        DB_URL: url,
        DB_USER: 'postgres',
        DB_PASSWORD: password,
      },
    },
  );
  resources.defer(() => stopServer(java));
  let port;
  let failure;
  java.on('error', (error) => {
    failure = error;
  });
  createInterface({ input: java.stdout }).on('line', (line) => {
    const match = line.match(/Tomcat started on port (\d+)/);
    if (match) port = match[1];
    if (line.includes(' ERROR ')) console.error(line);
  });
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    stop.signal.throwIfAborted();
    if (failure) throw failure;
    if (java.exitCode !== null) throw Error('Сервер завершился до запуска');
    if (port) {
      const api = 'http://' + host + ':' + port;
      const response = await fetch(api + '/api/health', {
        signal: AbortSignal.timeout(3000),
      }).catch(() => null);
      if (response?.ok && (await response.json()).status === 'UP') return api;
    }
    await delay(500);
  }
  throw Error('Сервер не готов за 180 с');
}

async function runTests(baseURL) {
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  const env = { ...process.env, E2E_URL: baseURL, E2E_RUN: run, E2E_DEMO: demo ? '1' : '0' };
  if ('NO_COLOR' in env) {
    delete env.NO_COLOR;
    env.FORCE_COLOR = '0';
  }
  tests = spawn(process.execPath, [cli, 'test'], {
    stdio: 'inherit',
    windowsHide: true,
    env,
  });
  const [code] = await once(tests, 'exit');
  process.exitCode = code ?? 1;
  console.log('Отчёт Playwright:', join(run, 'report', 'index.html'));
}

async function stopServer(java) {
  if (java.pid && java.exitCode === null && java.signalCode === null) {
    const exited = once(java, 'exit');
    java.kill();
    const timeout = setTimeout(() => java.kill('SIGKILL'), 10_000);
    await exited;
    clearTimeout(timeout);
  }
}

try {
  const serve = await build();
  const password = randomBytes(24).toString('hex');
  stop.signal.throwIfAborted();
  const url = await database(password);
  const api = await startServer(url, password);
  const preview = await serve(api);
  resources.defer(() => preview.close());
  const baseURL = 'http://' + host + ':' + preview.httpServer.address().port;
  const health = await fetch(baseURL + '/api/health', { signal: AbortSignal.timeout(10000) });
  if (!health.ok || (await health.json()).status !== 'UP') throw Error('API клиента недоступно');
  console.log('Стенд готов:', baseURL);
  stop.signal.throwIfAborted();
  await runTests(baseURL);
  stop.signal.throwIfAborted();
} finally {
  await resources.disposeAsync();
}
