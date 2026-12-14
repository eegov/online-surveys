const clientErrors = new Map<number, string[]>([
  [400, ['VALIDATION_ERROR']],
  [401, ['UNAUTHORIZED', 'BAD_CREDENTIALS']],
  [403, ['FORBIDDEN', 'CSRF_INVALID']],
  [404, ['NOT_FOUND']],
  [409, ['EMAIL_TAKEN']],
]);

class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function unexpectedResponse(status: number) {
  return new ApiError(
    status,
    'UNEXPECTED_RESPONSE',
    'Сервер вернул неожиданный ответ. Повторите попытку позже.',
  );
}

export async function readJson(response: Response) {
  try {
    return await response.json();
  } catch (error) {
    // Для 5xx сбой сервера уже известен из заголовков, даже если тело недоступно.
    if (error instanceof SyntaxError || response.status >= 500) return null;
    throw error;
  }
}

/** Доверяем сообщению только для согласованной пары HTTP-статуса и кода ошибки. */
export async function responseError(response: Response): Promise<ApiError> {
  const { status } = response;
  if (status >= 500) {
    return new ApiError(
      status,
      'INTERNAL_ERROR',
      `Сервер недоступен: HTTP ${status}. Повторите попытку позже.`,
    );
  }

  const allowed = clientErrors.get(status);
  if (!allowed) return unexpectedResponse(status);

  const body = await readJson(response);
  if (
    !allowed.includes(body?.code) ||
    typeof body.message !== 'string' ||
    !/[а-яё]/i.test(body.message) ||
    /[<>\r\n]/.test(body.message)
  ) {
    return unexpectedResponse(status);
  }
  return new ApiError(status, body.code, body.message.trim());
}

export function apiErrorMessage(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'Не удалось связаться с сервером. Проверьте подключение и повторите попытку.';
}
