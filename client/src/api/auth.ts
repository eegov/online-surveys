export interface User {
  id: number | string;
  email: string;
}

export interface Credentials {
  email: string;
  password: string;
}

const base = '/api/auth';

class AuthError extends Error {}

export function authMessage(error: unknown) {
  return error instanceof AuthError
    ? error.message
    : 'Не удалось связаться с сервером. Попробуйте ещё раз.';
}

async function responseError(response: Response) {
  if ([400, 401, 403, 409].includes(response.status)) {
    const body = await response.json().catch(() => null);
    if (typeof body?.code === 'string' && typeof body.message === 'string' && body.message.trim()) {
      return new AuthError(body.message);
    }
  }
  return new AuthError('Сервер не смог выполнить запрос. Попробуйте ещё раз.');
}

async function readUser(response: Response): Promise<User> {
  const user = await response.json().catch(() => null);
  if (
    (typeof user?.id !== 'number' && typeof user?.id !== 'string') ||
    typeof user.email !== 'string' ||
    !user.email.trim()
  ) {
    throw new AuthError('Не удалось проверить данные пользователя.');
  }
  return { id: user.id, email: user.email };
}

export async function currentUser(signal: AbortSignal): Promise<User | null> {
  const response = await fetch(`${base}/me`, { signal, cache: 'no-store' });
  if (response.status === 401) {
    // Завершаем чтение до смены состояния и отмены запроса в cleanup эффекта.
    await response.text();
    return null;
  }
  if (response.status !== 200) throw await responseError(response);
  return readUser(response);
}

export class SessionExpiredError extends AuthError {
  constructor() {
    super('Сессия истекла. Войдите снова.');
  }
}

export async function csrfToken(signal?: AbortSignal) {
  const response = await fetch(`${base}/csrf`, { cache: 'no-store', ...(signal && { signal }) });
  if (response.status === 401) throw new SessionExpiredError();
  if (response.status !== 204) throw await responseError(response);

  const prefix = 'XSRF-TOKEN=';
  const token = document.cookie
    .split('; ')
    .find((cookie) => cookie.startsWith(prefix))
    ?.slice(prefix.length);
  if (!token) throw new AuthError('Разрешите cookie в браузере и попробуйте ещё раз.');
  return decodeURIComponent(token);
}

const success = { register: 201, login: 200, logout: 204 };

async function post(action: keyof typeof success, credentials?: Credentials) {
  const token = await csrfToken();
  const response = await fetch(`${base}/${action}`, {
    method: 'POST',
    headers: {
      'X-XSRF-TOKEN': token,
      ...(credentials && { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(credentials),
  });
  const expired = action === 'logout' && response.status === 401;
  if (!expired && response.status !== success[action]) throw await responseError(response);
  if (expired) await response.text();
  if (action === 'login') await readUser(response);
}

export const register = (credentials: Credentials) => post('register', credentials);
export const login = (credentials: Credentials) => post('login', credentials);
export const logout = () => post('logout');
