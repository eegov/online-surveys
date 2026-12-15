import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { ResponsePage } from './ResponsePage';

function page(sessionId: number | string) {
  return (
    <MemoryRouter initialEntries={['/s/demo']}>
      <Routes>
        <Route path="/s/:publicId" element={<ResponsePage sessionId={sessionId} />} />
      </Routes>
    </MemoryRouter>
  );
}

afterEach(() => {
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});

it('не открывает личную форму с округлённым id аккаунта', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(null, { status: 204 }));
  render(page(Number.MAX_SAFE_INTEGER + 1));
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить аккаунт');
  expect(fetch).not.toHaveBeenCalled();
});

it('после потери подтверждения хранит ввод только для исходного аккаунта', async () => {
  document.cookie = 'XSRF-TOKEN=test; path=/';
  const form = {
    id: 1,
    title: 'Книги',
    questions: [{ id: 2, text: 'Почему?', type: 'TEXT', required: true }],
  };
  const post = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ key: 'first', form }))
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce(Response.json({ key: 'second', form }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) =>
    url === '/api/auth/csrf' ? new Response(null, { status: 204 }) : post(url, init),
  );
  const view = render(page('9007199254740993'));
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Личный ответ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить ответы' }));
  await screen.findByRole('button', { name: 'Повторить отправку' });
  view.rerender(page('9007199254740993'));
  expect(screen.getByDisplayValue('Личный ответ')).toBeVisible();
  expect(post).toHaveBeenCalledTimes(2);
  view.rerender(page('9007199254740992'));
  expect(screen.queryByDisplayValue('Личный ответ')).toBeNull();
  expect(await screen.findByRole('textbox')).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Повторить отправку' })).toBeNull();
  expect(post.mock.calls.map(([url]) => url)).toEqual([
    '/api/public/surveys/demo',
    '/api/public/surveys/demo/submissions',
    '/api/public/surveys/demo',
  ]);
});
