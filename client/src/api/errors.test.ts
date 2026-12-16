import { describe, expect, it } from 'vitest';
import { apiErrorMessage, responseError } from './errors';

describe('ответы API об ошибках', () => {
  it.each([
    [400, 'VALIDATION_ERROR', 'Проверьте введённые данные.'],
    [400, 'VALIDATION_ERROR', 'Уберите управляющие символы из логина'],
    [400, 'VALIDATION_ERROR', 'Укажите логин; Укажите пароль'],
    [400, 'VALIDATION_ERROR', 'Логин должен быть не длиннее 255 символов'],
    [400, 'VALIDATION_ERROR', 'Укажите логин'],
    [401, 'UNAUTHORIZED', 'Требуется вход в систему.'],
    [401, 'BAD_CREDENTIALS', 'Неверный логин или пароль.'],
    [403, 'FORBIDDEN', 'Недостаточно прав для этого действия.'],
    [403, 'CSRF_INVALID', 'Сессия устарела. Обновите страницу.'],
    [404, 'NOT_FOUND', 'Опрос не найден.'],
    [409, 'LOGIN_TAKEN', 'Этот логин уже занят.'],
  ] as const)('сохраняет статус %i, код %s и сообщение', async (status, code, message) => {
    const response = Response.json({ code, message: ` ${message} ` }, { status });
    const error = await responseError(response);
    expect(error).toMatchObject({ status, code, message });
    expect(apiErrorMessage(error)).toBe(message);
  });

  it.each([
    [400, null],
    [409, { code: 'LOGIN_TAKEN', message: 'Запись в базу не удалась' }],
    [401, { code: 'BAD_CREDENTIALS', message: 'Сбой входа на internal-host' }],
    [400, { code: 'VALIDATION_ERROR', message: 'Укажите логин; Ошибка БД на internal-host' }],
    [400, { code: 'VALIDATION_ERROR', message: 42 }],
    [400, { code: 'VALIDATION_ERROR', message: '  ' }],
    [400, { code: 'VALIDATION_ERROR', message: 'NullPointerException' }],
    [403, { code: 'FORBIDDEN', message: '<html>Ошибка</html>' }],
    [403, { code: 'CSRF_INVALID', message: 'Ошибка\n at org.example.Service' }],
    [403, { code: 'FORBIDDEN', message: 'Ошибка БД на internal-host' }],
    [400, { code: 'VALIDATION_ERROR', message: 'Укажите логин; Ошибка БД на internal-host' }],
    [403, { code: 'OTHER', message: 'Ошибка базы данных' }],
    [404, { code: 'FORBIDDEN', message: 'Код не соответствует статусу' }],
    [418, { message: 'Внутренние детали' }],
  ] as const)('не выводит неожиданный ответ %i (%j)', async (status, body) => {
    const error = await responseError(Response.json(body, { status }));
    expect(error).toMatchObject({ status, code: 'UNEXPECTED_RESPONSE' });
    expect(apiErrorMessage(error)).toBe(
      'Сервер вернул неожиданный ответ. Повторите попытку позже.',
    );
  });

  it('обрабатывает не-JSON вместо ошибки API', async () => {
    const error = await responseError(new Response('Bad request', { status: 400 }));
    expect(error.code).toBe('UNEXPECTED_RESPONSE');
    expect(apiErrorMessage(error)).not.toContain('Bad request');
  });

  it.each([500, 502, 503])('не раскрывает тело ошибки %i', async (status) => {
    const response = Response.json(
      { code: 'INTERNAL_ERROR', message: 'Подробности сбоя' },
      { status },
    );
    const error = await responseError(response);
    expect(error).toMatchObject({ status, code: 'INTERNAL_ERROR' });
    expect(apiErrorMessage(error)).toContain('Повторите попытку позже');
    expect(apiErrorMessage(error)).not.toContain('Подробности');
  });

  it('не показывает текст исключения при сетевом сбое', () => {
    const message = apiErrorMessage(new TypeError('fetch failed at internal-host'));
    expect(message).toContain('Проверьте подключение');
    expect(message).not.toContain('internal-host');
  });
});
