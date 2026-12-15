import { csrfToken, SessionExpiredError } from './auth';

export type DraftFields = { title: string; description: string | null };
export type Draft = DraftFields & { id: string };

const base = '/api/surveys';
export const titleLimit = 200;

function toDraftId(value: unknown) {
  const id = Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === 'string' && validDraftId(id) ? id : null;
}

function validDraftId(id: string) {
  return /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

class DraftError extends Error {}

export function draftMessage(error: unknown, fallback: string) {
  return error instanceof DraftError ? error.message : fallback;
}

function checkStatus(response: Response, expected: number) {
  if (response.status === expected) return;
  if (response.status === 401) throw new SessionExpiredError();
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
  const id = toDraftId(data?.id);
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
  if (!validDraftId(id)) throw new DraftError('Опрос не найден.');
  const response = await fetch(base + '/' + id, { signal, cache: 'no-store' });
  checkStatus(response, 200);
  return readDraft(response, id);
}

async function writeDraft(id: string | undefined, fields: DraftFields | null, signal: AbortSignal) {
  const token = await csrfToken(signal).catch((error: unknown) => {
    if (error instanceof SessionExpiredError) throw error;
    throw new DraftError(
      'Не удалось подготовить запрос. Проверьте подключение и разрешите cookie.',
    );
  });
  signal.throwIfAborted();
  return fetch(id ? base + '/' + id : base, {
    method: fields ? (id ? 'PATCH' : 'POST') : 'DELETE',
    headers: {
      'X-XSRF-TOKEN': token,
      ...(fields && { 'Content-Type': 'application/json' }),
    },
    body: fields ? JSON.stringify(fields) : undefined,
    signal,
  });
}

export async function saveDraft(id: string | undefined, fields: DraftFields, signal: AbortSignal) {
  const response = await writeDraft(id, fields, signal);
  checkStatus(response, id ? 200 : 201);
  return readDraft(response, id);
}

export async function deleteDraft(id: string, signal: AbortSignal) {
  const response = await writeDraft(id, null, signal);
  checkStatus(response, 204);
}
