import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, Link } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../App';
import { ResponsePage } from './ResponsePage';

const path = '/api/public/surveys/demo';
const form = {
  id: 1,
  title: 'Пробный опрос',
  questions: [{ id: 2, type: 'TEXT', text: 'Почему?', required: true }],
};
const opened = () => Response.json({ key: 'first', form });
const error = (status: number, code: string) =>
  Response.json({ code, message: 'PRIVATE' }, { status });

afterEach(() => {
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});

function start(...responses: (Response | Promise<Response>)[]) {
  let csrf = 0;
  const post = vi.fn<typeof fetch>(async () => responses.shift()!);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (url === '/api/auth/me') return new Response(null, { status: 401 });
    if (url === '/api/auth/csrf') {
      document.cookie = 'XSRF-TOKEN=test' + ++csrf + '; path=/';
      return new Response(null, { status: 204 });
    }
    return post(url, init);
  });
  render(
    <MemoryRouter initialEntries={['/s/demo']}>
      <App />
    </MemoryRouter>,
  );
  return post;
}

async function submit() {
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Да' } });
  fireEvent.click(screen.getByRole('button', { name: 'Отправить ответы' }));
}

it('объясняет автору тестовый режим до и после отправки', async () => {
  start(Response.json({ key: 'test', form, test: true }), Response.json({ accepted: true }));
  expect(await screen.findByText(/не попадут в статистику/)).toBeVisible();
  await submit();
  expect(await screen.findByRole('status')).toHaveTextContent('не вошли в статистику');
});

it('повторяет только отправку с тем же ключом и ответом, обновляет CSRF', async () => {
  const post = start(
    opened(),
    new Response(null, { status: 503 }),
    Response.json({ accepted: false }),
    Response.json({ accepted: true }),
  );
  await submit();
  for (let i = 0; i < 2; i++) {
    const retry = await screen.findByRole('button', { name: 'Повторить отправку' });
    expect(screen.getByRole('textbox')).toHaveValue('Да');
    expect(screen.getByRole('textbox')).toBeDisabled();
    fireEvent.click(retry);
  }
  expect(await screen.findByText(/Спасибо/)).toHaveFocus();
  expect(post).toHaveBeenCalledTimes(4);
  post.mock.calls.forEach(([url, init], i) => {
    expect(url).toBe(i ? path + '/submissions' : path);
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-XSRF-TOKEN': 'test' + (i + 1) },
    });
    expect(init?.body).toBe(
      i
        ? JSON.stringify({ key: 'first', answers: [{ questionId: 2, textValue: 'Да' }] })
        : undefined,
    );
  });
});

it.each([
  [404, 'unpublished', 'Опрос ещё не опубликован'],
  [409, 'closed', 'Приём ответов закрыт'],
  [403, 'loginRequired', 'Чтобы пройти опрос, войдите в аккаунт'],
  [409, 'limitReached', 'Лимит прохождений исчерпан'],
  [410, 'FORM_EXPIRED', 'Срок действия формы истёк'],
  [403, 'CSRF', 'Форма недоступна'],
  [401, 'loginRequired', 'Форма недоступна'],
] as const)('скрывает форму при %i %s', async (status, code, message) => {
  start(opened(), error(status, code));
  await submit();
  await waitFor(() => expect(screen.getByRole('heading', { name: message })).toHaveFocus());
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(document.body).not.toHaveTextContent(/PRIVATE|Пробный|Почему/);
});

it('не открывает форму при отказе', async () => {
  start(error(409, 'closed'));
  expect(await screen.findByText('Приём ответов закрыт')).toBeVisible();
});
it.each([{}, { key: 'k', form: { ...form, questions: [{}] } }])(
  'отклоняет повреждённую форму',
  async (value) => {
    start(Response.json(value));
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось открыть');
  },
);

it('сбрасывает ввод при смене ссылки и сессии даже для того же id, игнорирует позднюю форму', async () => {
  let finish!: (r: Response) => void;
  const late = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  document.cookie = 'XSRF-TOKEN=test; path=/';
  const csrf = () => new Response(null, { status: 204 });
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(csrf())
    .mockResolvedValueOnce(opened())
    .mockResolvedValueOnce(csrf())
    .mockReturnValueOnce(late)
    .mockResolvedValueOnce(csrf())
    .mockResolvedValueOnce(Response.json({ key: 'second', form }));
  const page = (sessionId: number) => (
    <MemoryRouter initialEntries={['/s/demo']}>
      <Link to="/s/new">Далее</Link>
      <Routes>
        <Route path="s/:publicId" element={<ResponsePage sessionId={sessionId} />} />
      </Routes>
    </MemoryRouter>
  );
  const view = render(page(1));
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Да' } });
  fireEvent.click(screen.getByText('Далее'));
  expect(screen.queryByRole('textbox')).toBeNull();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  view.rerender(page(2));
  expect(request.mock.calls[3][1]?.signal?.aborted).toBe(true);
  expect(await screen.findByRole('textbox')).toHaveValue('');
  await act(async () => finish(error(409, 'closed')));
  expect(screen.getByRole('textbox')).toHaveValue('');
});
