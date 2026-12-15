import { csrfToken, currentUser, SessionExpiredError } from './auth';

export type DraftFields = { title: string; description: string | null };
export type Draft = DraftFields & { id: string };

const base = '/api/surveys';
export const titleLimit = 200;

function toLongId(value: unknown) {
  const id = Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === 'string' && validLongId(id) ? id : null;
}

function validLongId(id: string) {
  return /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

class DraftError extends Error {}

export function draftMessage(error: unknown, fallback: string) {
  return error instanceof DraftError ? error.message : fallback;
}

function checkStatus(response: Response, expected: number) {
  if (response.status === expected) return;
  if (response.status === 401 || response.status === 412) throw new SessionExpiredError();
  const messages: Record<number, string> = {
    400: 'Проверьте название и описание опроса.',
    403: 'Нет доступа к опросу или сессия устарела. Обновите страницу.',
    404: 'Опрос не найден.',
    409: 'Изменять и удалять можно только черновики.',
  };
  if (messages[response.status]) throw new DraftError(messages[response.status]);
  throw new Error('Неожиданный ответ сервера');
}

async function readDraft(response: Response, expectedId?: string): Promise<Draft> {
  const data = await response.json();
  const id = toLongId(data?.id);
  if (
    !id ||
    (expectedId && expectedId !== id) ||
    typeof data.title !== 'string' ||
    !data.title.trim() ||
    (data.description !== null && typeof data.description !== 'string')
  ) {
    throw new Error('Некорректный черновик');
  }
  return { id, title: data.title, description: data.description };
}

export async function loadDraft(id: string, signal: AbortSignal) {
  if (!validLongId(id)) throw new DraftError('Опрос не найден.');
  const response = await fetch(base + '/' + id, { signal, cache: 'no-store' });
  checkStatus(response, 200);
  return readDraft(response, id);
}

function accountId(value: number | string) {
  const id = toLongId(value);
  if (!id) throw new DraftError('Не удалось проверить аккаунт. Обновите страницу.');
  return id;
}

async function verifyAccount(expected: string, signal: AbortSignal) {
  const current = await currentUser(signal).catch(() => {
    throw new DraftError('Не удалось проверить аккаунт. Повторите попытку.');
  });
  if (!current || accountId(current.id) !== expected) throw new SessionExpiredError();
}

async function writeDraft(
  id: string | undefined,
  fields: DraftFields | null,
  userId: number | string,
  signal: AbortSignal,
) {
  const expected = accountId(userId);
  const token = await csrfToken(signal).catch((error: unknown) => {
    if (error instanceof SessionExpiredError) throw error;
    throw new DraftError(
      'Не удалось подготовить запрос. Проверьте подключение и разрешите cookie.',
    );
  });
  signal.throwIfAborted();
  await verifyAccount(expected, signal);
  signal.throwIfAborted();
  return fetch(id ? base + '/' + id : base, {
    method: fields ? (id ? 'PATCH' : 'POST') : 'DELETE',
    headers: {
      'X-XSRF-TOKEN': token,
      'X-Expected-User-Id': expected,
      ...(fields && { 'Content-Type': 'application/json' }),
    },
    body: fields ? JSON.stringify(fields) : undefined,
    signal,
  });
}

export async function saveDraft(
  id: string | undefined,
  fields: DraftFields,
  userId: number | string,
  signal: AbortSignal,
) {
  const response = await writeDraft(id, fields, userId, signal);
  checkStatus(response, id ? 200 : 201);
  return readDraft(response, id);
}

export async function deleteDraft(id: string, userId: number | string, signal: AbortSignal) {
  const response = await writeDraft(id, null, userId, signal);
  checkStatus(response, 204);
}
