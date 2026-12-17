import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fetchHealth } from '../api/health';
import { ServerStatus } from './ServerStatus';

function mockFetch(status: number, body: unknown) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body, { status }));
}

describe('чтение тела ответа после получения заголовков', () => {
  it('сохраняет ошибку 503 при обрыве потока и не читает тело повторно', async () => {
    const response = new Response(null, { status: 503 });
    const read = vi
      .spyOn(response, 'json')
      .mockRejectedValue(new TypeError('ERR_CONNECTION_RESET'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    await expect(fetchHealth()).rejects.toMatchObject({ status: 503, code: 'INTERNAL_ERROR' });
    expect(read).toHaveBeenCalledTimes(1);
    await expectDown();
  });

  it.each([200, 400, 401, 403, 404, 409])(
    'при обрыве потока после %i сообщает о сбое сети',
    async (status) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.error(new TypeError('ERR_CONNECTION_RESET'));
        },
      });
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream, { status }));
      await expect(fetchHealth()).rejects.toThrow('ERR_CONNECTION_RESET');
      await expectDown();
    },
  );

  it.each([200, 400, 401, 403, 404, 409])(
    'при неверном JSON после %i сообщает о неожиданном ответе',
    async (status) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"code":', { status }));
      await expect(fetchHealth()).rejects.toMatchObject({ code: 'UNEXPECTED_RESPONSE' });
      await expectDown();
    },
  );

  it.each([
    { status: 'UP', database: 'PostgreSQL' },
    { status: 'DOWN', database: '' },
  ])('не принимает некорректное тело 503 за состояние базы (%j)', async (body) => {
    mockFetch(503, body);
    await expect(fetchHealth()).rejects.toMatchObject({ status: 503, code: 'INTERNAL_ERROR' });
    await expectDown();
  });
});

async function expectDown() {
  render(<ServerStatus />);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveClass('status-down');
  expect(alert.textContent).toBe('Недопустим.');
}

describe('ServerStatus', () => {
  it('показывает нейтральное сообщение до ответа', () => {
    vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise<Response>(() => {}));
    render(<ServerStatus />);
    expect(screen.getByText('Проверяем сервер…').className).toBe('status');
  });

  it('показывает короткий статус без версии базы при UP', async () => {
    mockFetch(200, { status: 'UP', database: 'PostgreSQL 18.1' });
    render(<ServerStatus />);
    expect(await screen.findByText('Допустим.')).toHaveClass('status-up');
    expect(screen.queryByText(/PostgreSQL/)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/api/health');
  });

  it('сообщает о недоступной базе при ответе 503', async () => {
    mockFetch(503, { status: 'DOWN', database: 'unavailable' });
    await expectDown();
  });

  it('показывает отказ при ошибке сервера', async () => {
    mockFetch(500, {});
    await expectDown();
  });

  it('показывает отказ при сетевом сбое', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('ERR_CONNECTION_REFUSED'));
    await expectDown();
  });

  it.each([
    [400, 'VALIDATION_ERROR', 'Некорректный формат запроса'],
    [403, 'FORBIDDEN', 'Недостаточно прав для этого действия'],
    [403, 'CSRF_INVALID', 'Сессия устарела. Обновите страницу и повторите действие'],
    [404, 'NOT_FOUND', 'Ресурс не найден'],
  ] as const)('разбирает ошибку %i %s без вывода деталей', async (status, code, message) => {
    mockFetch(status, { code, message });
    await expect(fetchHealth()).rejects.toMatchObject({ status, code, message });
    await expectDown();
  });

  it('отличает ошибку прокси 503 от штатного состояния DOWN', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('<html>proxy</html>', { status: 503 }),
    );
    await expect(fetchHealth()).rejects.toMatchObject({ status: 503, code: 'INTERNAL_ERROR' });
    await expectDown();
  });

  it.each([
    null,
    { status: 'UP', database: ' ' },
    { status: 'UP', database: { detail: 'internal' } },
    { status: 'DOWN', database: 'internal' },
    { status: 'ERROR', database: 'internal' },
  ])('не выдаёт некорректный ответ 200 за состояние БД (%j)', async (body) => {
    mockFetch(200, body);
    await expect(fetchHealth()).rejects.toMatchObject({ code: 'UNEXPECTED_RESPONSE' });
    await expectDown();
  });
});
