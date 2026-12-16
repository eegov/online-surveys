// Разрешаем только публичные формулировки. Даже при верном коде в message могут быть детали сбоя.
const clientErrors: Record<number, Record<string, string[]>> = {
  400: {
    VALIDATION_ERROR: [
      'Проверьте введённые данные',
      'Некорректный формат запроса',
      'Укажите email',
      'Некорректный email',
      'Email должен быть не длиннее 255 символов',
      'Укажите логин',
      'Логин должен быть не длиннее 255 символов',
      'Уберите управляющие символы из логина',
      'Укажите пароль',
      'Пароль должен содержать от 8 до 72 символов',
      'Пароль слишком длинный: используйте до 36 символов кириллицы или до 72 латинских',
    ],
  },
  401: {
    UNAUTHORIZED: ['Требуется вход в систему'],
    BAD_CREDENTIALS: ['Неверный email или пароль', 'Неверный логин или пароль'],
  },
  403: {
    FORBIDDEN: ['Недостаточно прав для этого действия'],
    CSRF_INVALID: [
      'Сессия устарела. Обновите страницу и повторите действие',
      'Сессия устарела. Обновите страницу',
    ],
  },
  404: { NOT_FOUND: ['Ресурс не найден', 'Опрос не найден'] },
  409: {
    EMAIL_TAKEN: [
      'Этот логин уже занят',
      'Пользователь с таким email уже зарегистрирован',
      'Почта уже занята',
    ],
  },
};

function isPublicMessage(allowed: Record<string, string[]>, code: unknown, message: unknown) {
  if (typeof code !== 'string' || typeof message !== 'string' || !Object.hasOwn(allowed, code)) {
    return false;
  }
  const text = message.trim().replace(/\.$/, '');
  const parts = code === 'VALIDATION_ERROR' ? text.split('; ') : [text];
  return parts.every((part) => allowed[code].includes(part));
}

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

/** Проверяем статус, код и каждую часть составного сообщения валидации. */
export async function responseError(response: Response): Promise<ApiError> {
  const { status } = response;
  if (status >= 500) {
    return new ApiError(
      status,
      'INTERNAL_ERROR',
      `Сервер недоступен: HTTP ${status}. Повторите попытку позже.`,
    );
  }

  const allowed = clientErrors[status];
  if (!allowed) return unexpectedResponse(status);

  const body = await readJson(response);
  if (!isPublicMessage(allowed, body?.code, body?.message)) return unexpectedResponse(status);
  return new ApiError(status, body.code, body.message.trim());
}

export function apiErrorMessage(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'Не удалось связаться с сервером. Проверьте подключение и повторите попытку.';
}
