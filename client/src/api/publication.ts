import { exactId, isLongId } from './longId';
export type SurveyStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED';

export interface SurveyPublication {
  surveyId: number | string;
  status: SurveyStatus;
  publicId: string | null;
  publicPath: string | null;
}

export type PublicationAction = 'publish' | 'close' | 'reopen';

export class PublicationApiError extends Error {
  readonly expired: boolean;
  readonly conflict: boolean;
  readonly uncertain: boolean;
  readonly accessLost: boolean;

  constructor(
    message: string,
    options?: { expired?: boolean; conflict?: boolean; uncertain?: boolean; accessLost?: boolean },
  ) {
    super(message);
    this.expired = options?.expired ?? false;
    this.conflict = options?.conflict ?? false;
    this.uncertain = options?.uncertain ?? false;
    this.accessLost = options?.accessLost ?? false;
  }
}

export function isPublicationSessionExpired(error: unknown): boolean {
  return error instanceof PublicationApiError && error.expired;
}

export function isPublicationAccessLost(error: unknown): boolean {
  return error instanceof PublicationApiError && error.accessLost;
}

export function publicationMessage(error: unknown, fallback: string): string {
  return error instanceof PublicationApiError ? error.message : fallback;
}

export function buildRespondentUrl(publicPath: string, origin = window.location.origin): string {
  return new URL(publicPath, origin).toString();
}

export const statusLabels: Record<SurveyStatus, string> = {
  DRAFT: 'Черновик',
  PUBLISHED: 'Опубликован',
  CLOSED: 'Закрыт',
};

const statusFallbacks: Record<number, string> = {
  400: 'Некорректный идентификатор опроса.',
  403: 'Нет доступа или сессия устарела. Обновите страницу.',
  404: 'Опрос не найден.',
  409: 'Состояние опроса уже изменилось.',
};

function validSurveyId(id: string): boolean {
  return /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

function isValidStatus(value: unknown): value is SurveyStatus {
  return value === 'DRAFT' || value === 'PUBLISHED' || value === 'CLOSED';
}

function isValidPublicPath(value: unknown): value is string | null {
  if (value === null) return true;
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//');
}

async function publicationJson(response: Response): Promise<unknown> {
  return JSON.parse(
    await response.text(),
    (key: string, value: unknown, context?: { source?: string }) =>
      key === 'surveyId' && typeof value === 'number' ? exactId('id', value, context) : value,
  );
}

function isValidPublicId(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0);
}

function hasConsistentLink(
  status: SurveyStatus,
  publicId: string | null,
  publicPath: string | null,
): boolean {
  if (status === 'DRAFT') return publicId === null && publicPath === null;
  return publicId !== null && publicPath === `/s/${publicId}`;
}

function parsePublication(raw: unknown, expectedSurveyId?: string): SurveyPublication {
  if (!raw || typeof raw !== 'object') {
    throw new PublicationApiError('Некорректный ответ сервера.');
  }
  const { surveyId, status, publicId, publicPath } = raw as Record<string, unknown>;
  if (
    !isLongId(surveyId) ||
    (expectedSurveyId !== undefined && String(surveyId) !== expectedSurveyId) ||
    !isValidStatus(status) ||
    !isValidPublicId(publicId) ||
    !isValidPublicPath(publicPath) ||
    !hasConsistentLink(status, publicId, publicPath)
  ) {
    throw new PublicationApiError('Некорректный ответ сервера.');
  }
  return { surveyId, status, publicId, publicPath };
}

function parseErrorPayload(body: unknown, fallback: string): { code: string; msg: string } {
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  const code = typeof obj?.code === 'string' ? obj.code : '';
  const msg =
    code && typeof obj?.message === 'string' && obj.message.trim() ? obj.message : fallback;
  return { code, msg };
}

async function readError(response: Response, allowUncertain = true): Promise<PublicationApiError> {
  if (response.status === 401) {
    return new PublicationApiError('Сессия истекла. Войдите снова.', { expired: true });
  }
  const fallback = statusFallbacks[response.status];
  if (fallback) {
    const { code, msg } = parseErrorPayload(await response.json().catch(() => null), fallback);
    const accessLost =
      response.status === 404 || (response.status === 403 && code !== 'CSRF_INVALID');
    return new PublicationApiError(msg, { conflict: response.status === 409, accessLost });
  }
  return new PublicationApiError('Сервер не смог выполнить запрос. Попробуйте ещё раз.', {
    uncertain: allowUncertain && response.status >= 500,
  });
}

async function fetchCsrfToken(signal: AbortSignal): Promise<string> {
  let response: Response;
  try {
    response = await fetch('/api/auth/csrf', { cache: 'no-store', signal });
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    throw new PublicationApiError('Не удалось подготовить запрос. Попробуйте ещё раз.');
  }
  if (response.status === 401) {
    throw new PublicationApiError('Сессия истекла. Войдите снова.', { expired: true });
  }
  if (response.status !== 204) {
    if (response.status >= 500) {
      throw new PublicationApiError('Не удалось подготовить запрос. Попробуйте ещё раз.');
    }
    throw await readError(response, false);
  }
  const prefix = 'XSRF-TOKEN=';
  const raw = document.cookie
    .split('; ')
    .find((cookie) => cookie.startsWith(prefix))
    ?.slice(prefix.length);
  if (!raw) throw new PublicationApiError('Разрешите cookie в браузере и попробуйте ещё раз.');
  return decodeURIComponent(raw);
}

export async function loadPublication(
  surveyId: string,
  signal: AbortSignal,
): Promise<SurveyPublication> {
  if (!validSurveyId(surveyId)) {
    throw new PublicationApiError('Опрос не найден.', { accessLost: true });
  }
  const response = await fetch(`/api/surveys/${surveyId}/publication`, {
    signal,
    cache: 'no-store',
  });
  if (response.status !== 200) throw await readError(response, false);
  return parsePublication(await publicationJson(response).catch(() => null), surveyId);
}

async function readActionResult(
  response: Response,
  surveyId: string,
  action: PublicationAction,
  signal: AbortSignal,
): Promise<SurveyPublication> {
  let raw: unknown;
  try {
    raw = await publicationJson(response);
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    throw new PublicationApiError('Ответ сервера потерян.', { uncertain: true });
  }
  try {
    const parsed = parsePublication(raw, surveyId);
    if (parsed.status !== expectedStatusFor(action)) {
      throw new PublicationApiError('Ответ сервера повреждён.', { uncertain: true });
    }
    return parsed;
  } catch (error: unknown) {
    if (error instanceof PublicationApiError && error.uncertain) throw error;
    throw new PublicationApiError('Ответ сервера повреждён.', { uncertain: true });
  }
}

export async function runPublicationAction(
  surveyId: string,
  action: PublicationAction,
  signal: AbortSignal,
): Promise<SurveyPublication> {
  if (!validSurveyId(surveyId)) {
    throw new PublicationApiError('Опрос не найден.', { accessLost: true });
  }
  const token = await fetchCsrfToken(signal);
  signal.throwIfAborted();
  let response: Response;
  try {
    response = await fetch(`/api/surveys/${surveyId}/${action}`, {
      method: 'POST',
      headers: { 'X-XSRF-TOKEN': token },
      signal,
    });
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    throw new PublicationApiError('Ответ сервера потерян.', { uncertain: true });
  }
  if (response.status !== 200) throw await readError(response, true);
  return readActionResult(response, surveyId, action, signal);
}

export function expectedStatusFor(action: PublicationAction): SurveyStatus {
  return action === 'close' ? 'CLOSED' : 'PUBLISHED';
}
