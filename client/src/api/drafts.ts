import type { AccessMode } from '../components/AccessModeField';
import { csrfToken, currentUser, SessionExpiredError } from './auth';
import { exactId, isLongId } from './longId';

export type DraftFields = {
  title: string;
  description: string | null;
  accessMode?: AccessMode;
  attemptLimit?: number | null;
};
export type Draft = DraftFields & { id: string };

const base = '/api/surveys';
export const titleLimit = 200;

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
    409: 'Удалять можно только черновики.',
  };
  if (messages[response.status]) throw new DraftError(messages[response.status]);
  throw new Error('Неожиданный ответ сервера');
}

function readLimit(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2_147_483_647)
    return value;
  throw new Error('Некорректный лимит прохождений');
}

function readAccessMode(value: unknown): AccessMode | undefined {
  if (value === undefined || value === 'OPEN' || value === 'AUTHENTICATED') return value;
  throw new Error('Некорректный режим доступа');
}

async function readDraft(response: Response, expectedId?: string): Promise<Draft> {
  const data = JSON.parse(await response.text(), exactId);
  const id = data?.id;
  if (
    !isLongId(id) ||
    (expectedId && expectedId !== String(id)) ||
    typeof data.title !== 'string' ||
    !data.title.trim() ||
    (data.description !== null && typeof data.description !== 'string')
  ) {
    throw new Error('Некорректный черновик');
  }
  return {
    id: String(id),
    title: data.title,
    description: data.description,
    accessMode: readAccessMode(data.accessMode),
    attemptLimit: readLimit(data.attemptLimit),
  };
}

export async function loadDraft(id: string, signal: AbortSignal) {
  if (!isLongId(id)) throw new DraftError('Опрос не найден.');
  const response = await fetch(base + '/' + id, { signal, cache: 'no-store' });
  checkStatus(response, 200);
  return readDraft(response, id);
}

function accountId(value: number | string) {
  if (!isLongId(value)) throw new DraftError('Не удалось проверить аккаунт. Обновите страницу.');
  return String(value);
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
  if (id && response.status === 409)
    throw new DraftError('Настройки доступа можно менять только у черновика.');
  checkStatus(response, id ? 200 : 201);
  const saved = await readDraft(response, id);
  if (fields.accessMode && (saved.accessMode ?? 'OPEN') !== fields.accessMode)
    throw new DraftError('Сервер не подтвердил режим доступа. Проверьте настройки опроса.');
  if (fields.attemptLimit !== undefined && saved.attemptLimit !== fields.attemptLimit)
    throw new DraftError('Сервер не подтвердил лимит прохождений. Проверьте настройки опроса.');
  return saved;
}

export async function deleteDraft(id: string, userId: number | string, signal: AbortSignal) {
  const response = await writeDraft(id, null, userId, signal);
  checkStatus(response, 204);
}
