import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ServerStatus } from './ServerStatus';

function mockFetch(status: number, body: unknown) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );
}

describe('чтение тела ответа после получения заголовков', () => {
  it('сохраняет ошибку 503 при обрыве потока и не читает тело повторно', async () => {
    const response = new Response(null, { status: 503 });
    const read = vi
      .spyOn(response, 'json')
      .mockRejectedValue(new TypeError('ERR_CONNECTION_RESET'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    render(<ServerStatus />);
    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 503');
    expect(read).toHaveBeenCalledTimes(1);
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
      render(<ServerStatus />);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Проверьте подключение');
      expect(alert).not.toHaveTextContent('ERR_CONNECTION_RESET');
    },
  );

  it.each([200, 400, 401, 403, 404, 409])(
    'при неверном JSON после %i сообщает о неожиданном ответе',
    async (status) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"code":', { status }));
      render(<ServerStatus />);
      expect(await screen.findByRole('alert')).toHaveTextContent('неожиданный ответ');
    },
  );

  it.each([
    { status: 'UP', database: 'PostgreSQL' },
    { status: 'DOWN', database: '' },
  ])('не принимает некорректное тело 503 за состояние базы (%j)', async (body) => {
    mockFetch(503, body);
    render(<ServerStatus />);
    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 503');
    expect(screen.queryByText(/Сервер работает/)).not.toBeInTheDocument();
  });
});

describe('ServerStatus', () => {
  it('показывает версию базы, если сервер ответил UP', async () => {
    mockFetch(200, { status: 'UP', database: 'PostgreSQL 18.1' });
    render(<ServerStatus />);
    expect(await screen.findByText(/PostgreSQL 18\.1/)).toBeInTheDocument();
  });

  it('сообщает о недоступной базе при ответе 503', async () => {
    mockFetch(503, { status: 'DOWN', database: 'unavailable' });
    render(<ServerStatus />);
    expect(await screen.findByText(/база данных недоступна/)).toBeInTheDocument();
  });

  it('сообщает об ошибке сервера', async () => {
    mockFetch(500, {});
    render(<ServerStatus />);
    expect(await screen.findByText(/Сервер недоступен: HTTP 500/)).toBeInTheDocument();
  });

  it.each([
    [400, 'VALIDATION_ERROR', 'Некорректный формат запроса'],
    [403, 'FORBIDDEN', 'Недостаточно прав для этого действия'],
    [403, 'CSRF_INVALID', 'Сессия устарела. Обновите страницу и повторите действие'],
    [404, 'NOT_FOUND', 'Ресурс не найден'],
  ] as const)('показывает сообщение %i %s', async (status, code, message) => {
    mockFetch(status, { code, message });
    render(<ServerStatus />);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByText(/Сервер работает/)).not.toBeInTheDocument();
  });

  it('при сетевом сбое предлагает проверить подключение', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('ERR_CONNECTION_REFUSED'));
    render(<ServerStatus />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Проверьте подключение');
    expect(alert).not.toHaveTextContent('ERR_CONNECTION_REFUSED');
  });

  it('отличает ошибку прокси 503 от штатного состояния DOWN', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>proxy</html>', { status: 503 }),
    );
    render(<ServerStatus />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Сервер недоступен');
    expect(alert).not.toHaveTextContent('proxy');
    expect(screen.queryByText(/база данных недоступна/)).not.toBeInTheDocument();
  });

  it.each([
    null,
    { status: 'UP', database: ' ' },
    { status: 'UP', database: { detail: 'internal' } },
    { status: 'DOWN', database: 'internal' },
    { status: 'ERROR', database: 'internal' },
  ])('не выдаёт некорректный ответ 200 за состояние БД (%j)', async (body) => {
    mockFetch(200, body);
    render(<ServerStatus />);
    expect(await screen.findByRole('alert')).toHaveTextContent('неожиданный ответ');
    expect(screen.queryByText(/Сервер работает/)).not.toBeInTheDocument();
  });
});
