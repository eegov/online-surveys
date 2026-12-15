export type SurveyStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED';

export interface SurveyPublication {
  surveyId: number;
  status: SurveyStatus;
  publicId: string | null;
  publicPath: string | null;
}

export type PublicationAction = 'publish' | 'close' | 'reopen';

export class PublicationApiError extends Error {
  readonly expired: boolean;
  readonly conflict: boolean;
  readonly uncertain: boolean;

  constructor(
    message: string,
    options?: { expired?: boolean; conflict?: boolean; uncertain?: boolean },
  ) {
    super(message);
    this.expired = options?.expired ?? false;
    this.conflict = options?.conflict ?? false;
    this.uncertain = options?.uncertain ?? false;
  }
}

export function isPublicationSessionExpired(error: unknown): boolean {
  return error instanceof PublicationApiError && error.expired;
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

function isPositiveSafeId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValidPublicId(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0);
}

function parsePublication(raw: unknown): SurveyPublication {
  if (!raw || typeof raw !== 'object') {
    throw new PublicationApiError('Некорректный ответ сервера.');
  }
  const { surveyId, status, publicId, publicPath } = raw as Record<string, unknown>;
  if (
    !isPositiveSafeId(surveyId) ||
    !isValidStatus(status) ||
    !isValidPublicId(publicId) ||
    !isValidPublicPath(publicPath)
  ) {
    throw new PublicationApiError('Некорректный ответ сервера.');
  }
  return { surveyId, status, publicId, publicPath };
}

async function readError(response: Response): Promise<PublicationApiError> {
  if (response.status === 401) {
    return new PublicationApiError('Сессия истекла. Войдите снова.', { expired: true });
  }
  const fallback = statusFallbacks[response.status];
  if (fallback) {
    const body = await response.json().catch(() => null);
    const msg =
      typeof body?.code === 'string' && typeof body.message === 'string' && body.message.trim()
        ? body.message
        : fallback;
    return new PublicationApiError(msg, { conflict: response.status === 409 });
  }
  return new PublicationApiError('Сервер не смог выполнить запрос. Попробуйте ещё раз.', {
    uncertain: response.status >= 500,
  });
}

async function fetchCsrfToken(signal: AbortSignal): Promise<string> {
  const response = await fetch('/api/auth/csrf', { cache: 'no-store', signal });
  if (response.status === 401) {
    throw new PublicationApiError('Сессия истекла. Войдите снова.', { expired: true });
  }
  if (response.status !== 204) throw await readError(response);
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
  if (!validSurveyId(surveyId)) throw new PublicationApiError('Опрос не найден.');
  const response = await fetch(`/api/surveys/${surveyId}/publication`, {
    signal,
    cache: 'no-store',
  });
  if (response.status !== 200) throw await readError(response);
  return parsePublication(await response.json().catch(() => null));
}

export async function runPublicationAction(
  surveyId: string,
  action: PublicationAction,
  signal: AbortSignal,
): Promise<SurveyPublication> {
  if (!validSurveyId(surveyId)) throw new PublicationApiError('Опрос не найден.');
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
  if (response.status !== 200) throw await readError(response);
  return parsePublication(await response.json().catch(() => null));
}

export function expectedStatusFor(action: PublicationAction): SurveyStatus {
  return action === 'close' ? 'CLOSED' : 'PUBLISHED';
}
