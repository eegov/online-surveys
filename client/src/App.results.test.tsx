import { act, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import App from './App';

const user = { id: 1, login: 'demo@example.org' };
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
const reach = {
  uniqueRespondents: 3,
  averagePerRespondent: 1.33,
  repeatPercentage: 25,
  respondentsEstimated: true,
};
const data = {
  title: 'Книги',
  completedCount: 4,
  reach,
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
  expect(screen.getByRole('region', { name: 'Показатели охвата' })).toHaveTextContent(
    'Уникальных респондентов: 3',
  );
  expect(screen.getByText('Свой вариант')).toBeVisible();
  expect(screen.getByText('Ответ автора')).toBeVisible();
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/surveys/9223372036854775807/results', {
    signal: expect.any(AbortSignal),
    cache: 'no-store',
    headers: { 'X-Expected-User-Id': '1' },
  });
});

it('закрывает страницу при 401', async () => {
  request().mockResolvedValueOnce(failure(401));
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

it.each([
  { reach: undefined },
  { reach: { ...reach, respondentsEstimated: 'да' } },
  { reach: { ...reach, uniqueRespondents: 5 } },
  { reach: { ...reach, uniqueRespondents: 0 } },
  { reach: { ...reach, uniqueRespondents: 1.5 } },
  { reach: { ...reach, averagePerRespondent: null } },
  { reach: { ...reach, averagePerRespondent: 0.5 } },
  { reach: { ...reach, averagePerRespondent: 5 } },
  { reach: { ...reach, repeatPercentage: '25' } },
  { reach: { ...reach, repeatPercentage: -1 } },
  { reach: { ...reach, repeatPercentage: 100.01 } },
  { completedCount: 0, reach: { ...reach, uniqueRespondents: 0 } },
  {
    completedCount: 0,
    reach: { ...reach, uniqueRespondents: 1, averagePerRespondent: null, repeatPercentage: null },
  },
])('отклоняет несогласованные показатели охвата #%#', async (broken) => {
  // Контрольный /me успешен: без проверки показателей результаты были бы показаны.
  request()
    .mockResolvedValueOnce(Response.json({ ...data, ...broken }))
    .mockResolvedValueOnce(me());
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось');
  hidden();
});

it('принимает пустую выборку без среднего и доли повторных', async () => {
  const empty = { uniqueRespondents: 0, averagePerRespondent: null, repeatPercentage: null };
  request()
    .mockResolvedValueOnce(
      Response.json({ ...data, completedCount: 0, reach: { ...reach, ...empty } }),
    )
    .mockResolvedValueOnce(me());
  open();
  expect(await screen.findByText('Этот опрос пока никто не прошёл.')).toBeVisible();
  expect(document.body).not.toHaveTextContent('NaN');
});

const changed = () =>
  Response.json({ code: 'SESSION_CHANGED', message: 'PRIVATE' }, { status: 409 });

it('при А → Б → А не показывает данные Б и перепроверяет сессию только по запросу', async () => {
  let account = 1;
  let deliver!: () => void;
  let confirm!: () => void;
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (url === '/api/auth/me') {
      const snapshot = Response.json({ ...user, id: account });
      if (!confirm)
        return new Promise<Response>((resolve) => {
          confirm = () => resolve(snapshot);
        });
      return snapshot;
    }
    const expected = new Headers(init?.headers).get('X-Expected-User-Id');
    const reply =
      expected !== String(account) ? changed() : account === 2 ? Response.json(data) : failure(404);
    if (!deliver)
      return new Promise<Response>((resolve) => {
        deliver = () => resolve(reply);
      });
    return reply;
  });
  open();
  account = 2;
  await act(async () => confirm());
  expect(request.mock.calls[1][1]?.headers).toMatchObject({ 'X-Expected-User-Id': '1' });
  account = 1;
  await act(async () => deliver());
  hidden();
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert')).toHaveTextContent('Аккаунт изменился');
  fireEvent.click(screen.getByRole('button', { name: 'Проверить сессию' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет доступа');
  expect(request).toHaveBeenCalledTimes(4);
  hidden();
});

it('при сбое контрольного /me не показывает то, что уже пришло с сервера', async () => {
  request().mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(failure(500));
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить результаты');
  hidden();
});

it('скрывает данные при уходе и не восстанавливает после ошибки /me', async () => {
  request()
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(me())
    .mockResolvedValueOnce(failure(500));
  open();
  await screen.findByText('Ответ автора');
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  hidden();
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить сессию');
  hidden();
});

it('не смешивает соседние идентификаторы Long при проверке аккаунта', async () => {
  const id = '9007199254740993';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ ...user, id }))
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(Response.json({ ...user, id: '9007199254740992' }));
  open();
  expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
  expect(fetch.mock.calls[1][1]?.headers).toMatchObject({ 'X-Expected-User-Id': id });
  hidden();
});

it('игнорирует отложенный контрольный /me после смены сессии', async () => {
  let finish!: (r: Response) => void;
  const late = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const fetch = request()
    .mockResolvedValueOnce(Response.json(data))
    .mockReturnValueOnce(late)
    .mockResolvedValueOnce(Response.json({ ...user, id: 2 }))
    .mockResolvedValueOnce(failure(404));
  open();
  await screen.findByText('Загружаем результаты…');
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  fireEvent.focus(window);
  await screen.findByRole('alert');
  expect(fetch.mock.calls[2][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(me()));
  hidden();
});

it('не считает постороннюю ошибку 409 сменой сессии', async () => {
  request().mockResolvedValueOnce(failure(409));
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить результаты');
  hidden();
});

it('показывает соседние Long в вопросах и вариантах без округления', async () => {
  const body = JSON.stringify({
    ...data,
    questions: [choice, { id: 2, text: 'Почему?', type: 'TEXT', answers: ['Ответ'] }],
  })
    .replace('"id":1,', '"id":9007199254740992,')
    .replace('"id":2,', '"id":9007199254740993,')
    .replace('"optionId":7', '"optionId":9223372036854775807');
  request().mockResolvedValueOnce(new Response(body)).mockResolvedValueOnce(me());
  open();
  expect(await screen.findByText('2 пропуска')).toBeVisible();
  expect(screen.getByText('Ответ')).toBeVisible();
});
it('при возврате к результатам запускает один /me до нового запроса результатов', async () => {
  const fetch = request().mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(me());
  open();
  await screen.findByText('Ответ автора');
  let finish!: (r: Response) => void;
  fetch
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(me());
  await act(async () => fireEvent.focus(window));
  hidden();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/me',
    '/api/surveys/42/results',
    '/api/auth/me',
    '/api/auth/me',
  ]);
  await act(async () => finish(me()));
  expect(await screen.findByText('Ответ автора')).toBeVisible();
  expect(fetch.mock.calls.slice(4).map(([url]) => url)).toEqual([
    '/api/surveys/42/results',
    '/api/auth/me',
  ]);
});
