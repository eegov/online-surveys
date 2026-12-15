// Проверка входа через настоящее API в одноразовом окружении проверки образов (README, «Docker-образы»).
// Регистрирует двух временных авторов: это начальные данные только для базы этого запуска, которая живёт
// в tmpfs контейнера и удаляется вместе с ним. Пароли случайные, пароли и cookie остаются в памяти процесса
// и не выводятся.
//
// Запуск: node scripts/smoke-auth.mjs <адрес клиента на 127.0.0.1> <метка запуска surveys-smoke-...>
import { randomBytes } from 'node:crypto';

const [base, run] = process.argv.slice(2);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// Адрес только локальный и метка только от блока проверки: так авторы не попадут в базу развёрнутой системы
// или разработки случайным запуском.
let origin;
try {
  origin = new URL(base);
} catch {
  origin = null;
}
if (
  !origin ||
  origin.protocol !== 'http:' ||
  !LOOPBACK.has(origin.hostname) ||
  !/^surveys-smoke-\d+-\d+-\d+$/.test(run ?? '')
) {
  console.error(
    'Usage: node scripts/smoke-auth.mjs http://127.0.0.1:<port> surveys-smoke-<time>-<pid>-<random>',
  );
  process.exit(2);
}

/** HTTP-клиент со своими cookie: передаёт CSRF-токен из cookie XSRF-TOKEN в заголовке, как клиент в браузере. */
class Browser {
  #cookies = new Map();

  cookie(name) {
    return this.#cookies.get(name);
  }

  get(path) {
    return this.#send('GET', path);
  }

  post(path, body, { csrf = true } = {}) {
    return this.#send('POST', path, body, csrf);
  }

  async #send(method, path, body, csrf = false) {
    const headers = {};
    if (this.#cookies.size) {
      headers.cookie = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    if (method === 'POST') {
      headers['content-type'] = 'application/json';
      if (csrf && this.#cookies.has('XSRF-TOKEN'))
        headers['x-xsrf-token'] = this.#cookies.get('XSRF-TOKEN');
    }
    const response = await fetch(new URL(path, origin), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';');
      const name = pair.slice(0, pair.indexOf('=')).trim();
      const value = pair.slice(pair.indexOf('=') + 1).trim();
      // Сервер удаляет cookie пустым значением с Max-Age=0, например XSRF-TOKEN при выходе.
      if (
        value === '' ||
        attributes.some((attribute) => /^\s*max-age\s*=\s*0\s*$/i.test(attribute))
      ) {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, value);
      }
    }
    return {
      status: response.status,
      type: response.headers.get('content-type') ?? '',
      text: await response.text(),
    };
  }
}

/** Проверяет код ответа и для ответов с телом возвращает JSON. В ошибку попадают только код и message сервера. */
function expect(response, status, step) {
  let json = null;
  if (response.type.startsWith('application/json')) {
    try {
      json = JSON.parse(response.text);
    } catch {
      json = null;
    }
  }
  if (response.status !== status) {
    const detail = json?.code ? ` ${json.code}: ${json.message}` : '';
    throw new Error(`${step}: ожидался ${status}, получен ${response.status}${detail}`);
  }
  return json;
}

function expectError(response, status, code, step) {
  const json = expect(response, status, step);
  if (json?.code !== code)
    throw new Error(`${step}: ожидался код ошибки ${code}, получен ${json?.code}`);
}

function expectUser(json, user, step) {
  if (
    json?.email !== user.email ||
    !Number.isInteger(json?.id) ||
    (user.id !== undefined && json.id !== user.id)
  ) {
    throw new Error(`${step}: ответ не совпадает с автором ${user.email}`);
  }
  return json.id;
}

async function checkCsrfIsRequired() {
  const browser = new Browser();
  expect(await browser.get('/api/auth/csrf'), 204, 'csrf: GET /api/auth/csrf');
  if (!browser.cookie('XSRF-TOKEN')) throw new Error('csrf: нет cookie XSRF-TOKEN');
  const credentials = {
    email: `csrf-${run}@example.test`,
    password: randomBytes(24).toString('base64url'),
  };
  const response = await browser.post('/api/auth/register', credentials, { csrf: false });
  expectError(response, 403, 'CSRF_INVALID', 'csrf: регистрация без X-XSRF-TOKEN');
  console.log('auth: регистрация без X-XSRF-TOKEN 403 CSRF_INVALID');
}

/** Регистрирует автора и проходит вход, /me, выход и повторный вход. Возвращает его клиент с открытой сессией. */
async function checkAuthor(label) {
  // 32 символа ASCII: в пределах 8-72 символов и 72 байт BCrypt.
  const user = {
    email: `${label}-${run}@example.test`,
    password: randomBytes(24).toString('base64url'),
  };
  const credentials = { email: user.email, password: user.password };
  const browser = new Browser();
  const step = (name) => `${label}: ${name}`;

  expectError(await browser.get('/api/auth/me'), 401, 'UNAUTHORIZED', step('/me до входа'));
  expect(await browser.get('/api/auth/csrf'), 204, step('GET /api/auth/csrf'));
  expect(await browser.post('/api/auth/register', credentials), 201, step('регистрация'));
  // Регистрация не входит в систему.
  expectError(
    await browser.get('/api/auth/me'),
    401,
    'UNAUTHORIZED',
    step('/me после регистрации'),
  );

  const tokenBeforeLogin = browser.cookie('XSRF-TOKEN');
  user.id = expectUser(
    expect(await browser.post('/api/auth/login', credentials), 200, step('вход')),
    user,
    step('вход'),
  );
  if (!browser.cookie('JSESSIONID')) throw new Error(step('после входа нет cookie сессии'));
  if (browser.cookie('XSRF-TOKEN') === tokenBeforeLogin)
    throw new Error(step('CSRF-токен после входа не сменился'));
  expectUser(
    expect(await browser.get('/api/auth/me'), 200, step('/me после входа')),
    user,
    step('/me после входа'),
  );

  expect(await browser.post('/api/auth/logout'), 204, step('выход'));
  expectError(await browser.get('/api/auth/me'), 401, 'UNAUTHORIZED', step('/me после выхода'));

  expect(
    await browser.get('/api/auth/csrf'),
    204,
    step('GET /api/auth/csrf перед повторным входом'),
  );
  expectUser(
    expect(await browser.post('/api/auth/login', credentials), 200, step('повторный вход')),
    user,
    step('повторный вход'),
  );
  expectUser(
    expect(await browser.get('/api/auth/me'), 200, step('/me после повторного входа')),
    user,
    step('/me после повторного входа'),
  );

  console.log(
    `auth: ${user.email} id ${user.id}: /me без входа 401, регистрация 201, вход 200, /me 200, ` +
      'выход 204, /me 401, повторный вход 200, /me 200',
  );
  return { user, browser };
}

try {
  await checkCsrfIsRequired();
  const first = await checkAuthor('author-a');
  const second = await checkAuthor('author-b');
  if (first.user.id === second.user.id) throw new Error('у двух авторов одинаковый id');
  if (first.browser.cookie('JSESSIONID') === second.browser.cookie('JSESSIONID')) {
    throw new Error('у двух авторов одинаковая cookie сессии');
  }
  // Каждая сессия по-прежнему принадлежит своему автору.
  for (const { user, browser } of [first, second]) {
    expectUser(
      expect(await browser.get('/api/auth/me'), 200, `${user.email}: /me`),
      user,
      `${user.email}: /me`,
    );
  }
  console.log('auth: OK, два автора с разными id и разными сессиями');
} catch (error) {
  console.error(`auth: FAILED: ${error.message}`);
  process.exitCode = 1;
}
