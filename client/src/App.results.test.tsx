import { act, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import App from './App';

const user = { id: 1, email: 'demo@example.org' };
const me = () => Response.json(user);
const choice = {
  id: 1,
  text: 'Выбор',
  type: 'SINGLE_CHOICE',
  percentageBase: 'SUBMISSIONS',
  otherAnswers: ['Свой вариант'],
  distribution: [
    { kind: 'OPTION', text: 'Да', optionId: 7, count: 1, percentage: 25 },
    { kind: 'SKIPPED', text: 'Без ответа', optionId: null, count: 2, percentage: 50 },
    { kind: 'OTHER', text: 'Другое', optionId: null, count: 1, percentage: 25 },
  ],
};
const data = {
  title: 'Книги',
  completedCount: 4,
  questions: [choice, { id: 2, text: 'Почему?', type: 'TEXT', answers: ['Ответ автора'] }],
};
const path = '/surveys/42/results';
const failure = (status: number) =>
  Response.json({ code: 'NOT_FOUND', message: 'PRIVATE' }, { status });

function open(url = path) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Link to="/surveys/7/results">Другой</Link>
      <App />
    </MemoryRouter>,
  );
}
function request() {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(me());
}
function hidden() {
  expect(document.body).not.toHaveTextContent(/Книги|Ответ автора|Свой вариант|PRIVATE/);
}

it('показывает результаты автора по точному ID, различает пропуски и ответы', async () => {
  const fetch = request().mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(me());
  open('/surveys/9223372036854775807/results');
  expect(await screen.findByText('2 пропуска')).toBeVisible();
  expect(screen.getByText('Свой вариант')).toBeVisible();
  expect(screen.getByText('Ответ автора')).toBeVisible();
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/surveys/9223372036854775807/results', {
    signal: expect.any(AbortSignal),
    cache: 'no-store',
    headers: { 'X-Expected-User-Id': '1' },
  });
});

it.each([401, 409])('закрывает страницу при %i', async (status) => {
  request().mockResolvedValueOnce(failure(status));
  open();
  expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
  hidden();
});

it('не запрашивает результаты гостю', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(failure(401));
  open();
  expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([403, 404])('не раскрывает результаты при %i', async (status) => {
  request().mockResolvedValueOnce(failure(status));
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет доступа');
  hidden();
});

it('исключает запрос для id за пределом Long', async () => {
  const fetch = request();
  open('/surveys/9223372036854775808/results');
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет доступа');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('не отправляет округлённый id автора', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ ...user, id: Number.MAX_SAFE_INTEGER + 1 }));
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('повторяет запрос после сбоя, скрывает результаты при возврате в другую сессию', async () => {
  request()
    .mockResolvedValueOnce(failure(500))
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(me())
    .mockResolvedValueOnce(failure(401));
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Попробовать ещё раз' }));
  expect(await screen.findByText('Ответ автора')).toBeVisible();
  fireEvent.focus(window);
  expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
  hidden();
});

it('скрывает результаты до повторной проверки сессии', async () => {
  request()
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(Response.json({ ...user, id: 2 }));
  open();
  expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
  hidden();
});

it('при переходе скрывает старый ответ даже если новый запрос завершился ошибкой', async () => {
  request()
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(me())
    .mockResolvedValueOnce(failure(500));
  open();
  await screen.findByText('Ответ автора');
  fireEvent.click(screen.getByText('Другой'));
  hidden();
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось');
  hidden();
});

it('отменяет загрузку при смене id и игнорирует запоздалый результат', async () => {
  let finish!: (response: Response) => void;
  const fetch = request()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(failure(404));
  open();
  await screen.findByText('Загружаем результаты…');
  fireEvent.click(screen.getByText('Другой'));
  await screen.findByRole('alert');
  expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(Response.json(data)));
  hidden();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each(
  [
    null,
    [choice, choice],
    [null],
    [{ ...choice, distribution: [{ ...choice.distribution[0], percentage: 101 }] }],
    [{ ...choice, otherAnswers: [{}] }],
    [{ ...choice, type: 'TEXT', answers: [{}] }],
  ].map((questions) => ({ questions })),
)('отклоняет повреждённые результаты #%#', async ({ questions }) => {
  request().mockResolvedValueOnce(Response.json({ ...data, questions }));
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось');
  hidden();
});
