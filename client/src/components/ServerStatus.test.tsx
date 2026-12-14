import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ServerStatus } from './ServerStatus';

function mockFetch(status: number, body: unknown) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );
}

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
