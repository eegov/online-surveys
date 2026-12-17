import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';
afterEach(() => {
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});
const account = (id: number) => Response.json({ id, login: 'demo' + id + '@example.invalid' });
const guest = () => new Response(null, { status: 401 });
function setup(initial = guest()) {
  document.cookie = 'XSRF-TOKEN=test; path=/';
  const form = {
    id: 1,
    title: 'Книги',
    questions: [{ id: 2, text: 'Почему?', type: 'TEXT', required: true }],
  };
  const me = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(initial);
  const submit = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce(Response.json({ accepted: true }));
  const open = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ key: 'first', form }))
    .mockResolvedValueOnce(Response.json({ key: 'second', form }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (url === '/api/auth/me') return me();
    if (url === '/api/auth/csrf') return new Response(null, { status: 204 });
    if (String(url).endsWith('/submissions')) return submit(url, init);
    return open();
  });
  render(
    <MemoryRouter initialEntries={['/s/demo']}>
      <App />
    </MemoryRouter>,
  );
  return { me, submit, open };
}

it.each([guest, () => account(1)])(
  'скрывает ввод при возврате и сбрасывает попытку после входа Б, исходная сессия %s',
  async (initial) => {
    const { me, submit, open } = setup(initial());
    let finish!: (value: Response) => void;
    me.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const input = await screen.findByRole('textbox');
    fireEvent.change(input, { target: { value: 'Личный ответ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить ответы' }));
    await screen.findByRole('button', { name: 'Повторить отправку' });
    fireEvent.focus(window);
    fireEvent(document, new Event('visibilitychange'));
    expect(me).toHaveBeenCalledTimes(2);
    expect(input).not.toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Создать опрос' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Мои опросы' })).toBeNull();
    await act(async () => finish(account(2)));
    expect(await screen.findByRole('textbox')).toHaveValue('');
    expect(screen.queryByDisplayValue('Личный ответ')).toBeNull();
    expect(screen.getByRole('link', { name: 'Создать опрос' })).toHaveAttribute(
      'href',
      '/surveys/new',
    );
    expect(submit).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(2);
  },
);

it('прячет ввод при сбое /me и сохраняет идентичный повтор для гостя', async () => {
  const { me, submit, open } = setup();
  me.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(guest());
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'Личный ответ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить ответы' }));
  await screen.findByRole('button', { name: 'Повторить отправку' });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  expect(input).not.toBeVisible();
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  const retry = await screen.findByRole('button', { name: 'Повторить проверку' });
  expect(input).not.toBeVisible();
  expect(screen.queryByRole('button', { name: 'Повторить отправку' })).toBeNull();
  fireEvent.click(retry);
  await waitFor(() => expect(input).toBeVisible());
  expect(input).toHaveValue('Личный ответ');
  fireEvent.click(screen.getByRole('button', { name: 'Повторить отправку' }));
  await screen.findByText(/Спасибо/);
  expect(open).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[0][1]?.body).toBe(submit.mock.calls[1][1]?.body);
});

it('игнорирует поздний ответ гостя после повторного ухода до новой проверки', async () => {
  const { me } = setup();
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'Секрет' } });
  let finish!: (value: Response) => void;
  me.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  ).mockResolvedValueOnce(account(2));
  fireEvent.focus(window);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  await act(async () => finish(guest()));
  expect(input).not.toBeVisible();
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  expect(await screen.findByRole('textbox')).toHaveValue('');
  expect(input).not.toBeInTheDocument();
});
it.each([guest, () => account(1)])(
  'повторный focus после blur не принимает запоздалый /me %s',
  async (initial) => {
    const { me } = setup(initial());
    const input = await screen.findByRole('textbox');
    fireEvent.change(input, { target: { value: 'Личный ответ' } });
    let old!: (value: Response) => void;
    let fresh!: (value: Response) => void;
    me.mockReturnValueOnce(
      new Promise((resolve) => {
        old = resolve;
      }),
    ).mockReturnValueOnce(
      new Promise((resolve) => {
        fresh = resolve;
      }),
    );
    fireEvent.focus(window);
    fireEvent.blur(window);
    fireEvent.focus(window);
    await act(async () => old(initial()));
    expect(input).not.toBeVisible();
    expect(me).toHaveBeenCalledTimes(3);
    await act(async () => fresh(account(2)));
    expect(await screen.findByRole('textbox')).toHaveValue('');
    expect(input).not.toBeInTheDocument();
  },
);

it.each(['pending', 'failed'])(
  'на главной до проверки не раскрывает прежнего автора при %s',
  async (state) => {
    const { me } = setup(account(1));
    await screen.findByRole('textbox');
    let finish!: (value: Response) => void;
    if (state === 'failed') me.mockRejectedValueOnce(new TypeError('network'));
    me.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.focus(window);
    if (state === 'failed') await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('link', { name: 'Главная' }));
    expect(screen.queryByText('demo1@example.invalid')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Мои опросы' })).toBeNull();
    if (state === 'failed')
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить проверку' }));
    await act(async () => finish(account(2)));
    expect(await screen.findByText('demo2@example.invalid')).toBeVisible();
  },
);
