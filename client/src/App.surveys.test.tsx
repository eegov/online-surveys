import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const author = { id: 1, email: 'one@example.org' };
const other = { id: 2, email: 'two@example.org' };
const survey = { id: '7', title: 'Расписание', status: 'PUBLISHED', completedCount: 12 };
const unauthorized = () => new Response(null, { status: 401 });
const empty = () => new Response(null, { status: 204 });
const me = '/api/auth/me';
const list = '/api/surveys';

function openSurveys() {
  return render(
    <MemoryRouter initialEntries={['/surveys']}>
      <App />
    </MemoryRouter>,
  );
}

function deferredList() {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  return { pending, finish };
}

describe('кабинет автора', () => {
  it('запрашивает список только после проверки сессии и фильтрует без новых запросов', async () => {
    const { pending, finish } = deferredList();
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(author))
      .mockReturnValueOnce(pending);
    openSurveys();
    expect(await screen.findByText('Загружаем опросы…')).toHaveAttribute('role', 'status');
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(request).toHaveBeenNthCalledWith(2, list, {
      signal: expect.any(AbortSignal),
      cache: 'no-store',
      headers: { 'X-Expected-User-Id': '1' },
    });
    finish(Response.json([survey]));
    expect(
      await screen.findByRole('row', {
        name: 'Расписание Опубликован 12 Результаты опроса «Расписание»',
      }),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText('Состояние опроса'), { target: { value: 'DRAFT' } });
    expect(screen.getByRole('status')).toHaveTextContent('Нет опросов с таким состоянием');
    expect(request.mock.calls.map(([url]) => url)).toEqual([me, list]);
  });

  it('для гостя не загружает список', async () => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(unauthorized());
    openSurveys();
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
    expect(request.mock.calls.map(([url]) => url)).toEqual([me]);
  });

  it.each([
    ['HTTP 500', async () => new Response('internal-host', { status: 500 })],
    [
      'сеть',
      async () => {
        throw new TypeError('internal-host');
      },
    ],
    ['неверный JSON', async () => new Response('internal-host')],
    ['неверное поле', async () => Response.json([{ ...survey, completedCount: null }])],
  ] as const)('при сбое (%s) даёт повторить только GET списка', async (_, result) => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(author))
      .mockImplementationOnce(result)
      .mockResolvedValueOnce(Response.json([]));
    openSurveys();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить опросы');
    expect(document.body).not.toHaveTextContent('internal-host');
    expect(request).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByText(/У вас пока нет опросов/)).toHaveAttribute('role', 'status');
    expect(request.mock.calls.map(([url]) => url)).toEqual([me, list, list]);
  });
});

describe('смена сессии в соседней вкладке', () => {
  const nextSurvey = { ...survey, title: 'Опрос второго автора' };

  it('при смене между /me и списком повторяет чтение под новой подписью', async () => {
    const { pending, finish } = deferredList();
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json([nextSurvey]));
    openSurveys();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(author.email)).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    finish(Response.json(other));
    expect(await screen.findByText(nextSurvey.title)).toBeVisible();
    expect(screen.getByText(other.email)).toBeVisible();
    const headers = request.mock.calls
      .filter(([url]) => url === list)
      .map(([, init]) => new Headers(init?.headers).get('X-Expected-User-Id'));
    expect(headers).toEqual(['1', '2']);
  });

  it.each(['focus', 'visibilitychange'])(
    'убирает прежний список при %s до ответа /me',
    async (event) => {
      const { pending, finish } = deferredList();
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json(author))
        .mockResolvedValueOnce(Response.json([survey]))
        .mockReturnValueOnce(pending)
        .mockResolvedValueOnce(Response.json([nextSurvey]));
      openSurveys();
      await screen.findByText(survey.title);
      if (event === 'focus') fireEvent.focus(window);
      else fireEvent(document, new Event('visibilitychange'));
      expect(screen.queryByText(survey.title)).not.toBeInTheDocument();
      expect(screen.queryByText(author.email)).not.toBeInTheDocument();
      finish(Response.json(other));
      expect(await screen.findByText(nextSurvey.title)).toBeVisible();
      expect(screen.getByText(other.email)).toBeVisible();
    },
  );

  it('при возврате игнорирует запоздалый список предыдущей сессии', async () => {
    const { pending, finish } = deferredList();
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(author))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json(other))
      .mockResolvedValueOnce(Response.json([nextSurvey]));
    openSurveys();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    fireEvent.focus(window);
    expect(await screen.findByText(nextSurvey.title)).toBeVisible();
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => finish(Response.json([survey])));
    expect(screen.getByText(other.email)).toBeVisible();
    expect(screen.queryByText(survey.title)).not.toBeInTheDocument();
  });
});

describe('сессия при загрузке списка', () => {
  it('после 401 скрывает автора до ответа /me и возвращает гостя на вход', async () => {
    const { pending, finish } = deferredList();
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(unauthorized())
      .mockReturnValueOnce(pending);
    openSurveys();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(author.email)).not.toBeInTheDocument();
    expect(screen.queryByText('Мои опросы')).not.toBeInTheDocument();
    finish(unauthorized());
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
    expect(request.mock.calls.map(([url]) => url)).toEqual([me, list, me]);
  });

  it('при повторном 401 останавливается и ждёт ручной проверки', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(Response.json(other))
      .mockResolvedValueOnce(Response.json([]));
    openSurveys();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить сессию');
    expect(screen.queryByText(author.email)).not.toBeInTheDocument();
    expect(request.mock.calls.map(([url]) => url)).toEqual([me, list, me, list]);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    expect(await screen.findByText(/У вас пока нет опросов/)).toBeVisible();
    expect(screen.getByText(other.email)).toBeVisible();
  });
});

afterEach(() => {
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});

it('при смене автора отменяет GET и игнорирует запоздалый ответ первого автора', async () => {
  const { pending, finish } = deferredList();
  document.cookie = 'XSRF-TOKEN=test; path=/';
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(author))
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(Response.json(other))
    .mockResolvedValueOnce(Response.json(other))
    .mockResolvedValueOnce(Response.json([{ ...survey, title: 'Новый опрос' }]));
  openSurveys();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  fireEvent.click(await screen.findByRole('button', { name: 'Выйти' }));
  const email = await screen.findByLabelText('Электронная почта');
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  fireEvent.change(email, { target: { value: other.email } });
  fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'test-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  expect(await screen.findByText('Новый опрос')).toBeVisible();
  await act(async () => finish(Response.json([survey])));
  expect(screen.queryByText(survey.title)).not.toBeInTheDocument();
  expect(screen.getByText(other.email)).toBeVisible();
  expect(screen.getByRole('rowheader')).toHaveTextContent('Новый опрос');
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    me,
    list,
    '/api/auth/csrf',
    '/api/auth/logout',
    '/api/auth/csrf',
    '/api/auth/login',
    me,
    list,
  ]);
});

it('при смене вкладки различает соседние Long в /me и заголовке списка', async () => {
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      new Response('{"id":9007199254740993,"email":"one@example.org"}', {
        headers: { 'X-User-Id': '9007199254740993' },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ code: 'SESSION_CHANGED', message: 'Аккаунт изменился' }, { status: 409 }),
    )
    .mockResolvedValueOnce(
      new Response('{"id":9007199254740992,"email":"two@example.org"}', {
        headers: { 'X-User-Id': '9007199254740992' },
      }),
    )
    .mockResolvedValueOnce(Response.json([survey]));
  openSurveys();
  expect(await screen.findByText(survey.title)).toBeVisible();
  expect(screen.getByText(other.email)).toBeVisible();
  expect(screen.queryByText(author.email)).not.toBeInTheDocument();
  expect(
    request.mock.calls
      .filter(([url]) => url === list)
      .map(([, init]) => new Headers(init?.headers).get('X-Expected-User-Id')),
  ).toEqual(['9007199254740993', '9007199254740992']);
});

it('не отправляет округлённый id без точного подтверждения сервера', async () => {
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('{"id":9007199254740993,"email":"one@example.org"}'));
  openSurveys();
  expect(await screen.findByText('Не удалось загрузить опросы.')).toBeVisible();
  expect(request).toHaveBeenCalledTimes(1);
});

it('отклоняет соседний Long в заголовке, даже когда Number совпал бы', async () => {
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    new Response('{"id":9007199254740993,"email":"one@example.org"}', {
      headers: { 'X-User-Id': '9007199254740992' },
    }),
  );
  openSurveys();
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить сессию');
  expect(request).toHaveBeenCalledTimes(1);
});

it('отбрасывает запоздалый /me списка после повторного ухода до свежего ответа', async () => {
  const stale = deferredList();
  const fresh = deferredList();
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json(author))
    .mockResolvedValueOnce(Response.json([survey]))
    .mockReturnValueOnce(stale.pending)
    .mockReturnValueOnce(fresh.pending)
    .mockResolvedValueOnce(Response.json([]));
  openSurveys();
  await screen.findByText(survey.title);
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  function change(state: DocumentVisibilityState) {
    visibility.mockReturnValue(state);
    fireEvent(document, new Event('visibilitychange'));
  }
  change('hidden');
  change('visible');
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  change('hidden');
  await act(async () => stale.finish(Response.json(author)));
  function expectPrivate() {
    expect(screen.queryByText(author.email)).toBeNull();
    expect(screen.queryByText(survey.title)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Выйти' })).toBeNull();
    expect(screen.getByText('Проверяем сессию…')).toBeVisible();
  }
  expectPrivate();
  expect(request.mock.calls[2][1]?.signal?.aborted).toBe(true);
  change('visible');
  fireEvent.focus(window);
  expectPrivate();
  await act(async () => fresh.finish(Response.json(other)));
  expect(await screen.findByText(other.email)).toBeVisible();
  expect(request.mock.calls.map(([url]) => url)).toEqual([me, list, me, me, list]);
  expect(request.mock.calls[4][1]?.headers).toMatchObject({ 'X-Expected-User-Id': '2' });
});

it('из списка открывает результаты и возвращается с точным ID автора', async () => {
  const id = '9007199254740993';
  const exact = () =>
    new Response('{"id":9007199254740993,"email":"one@example.org"}', {
      headers: { 'X-User-Id': id },
    });
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(exact())
    .mockResolvedValueOnce(
      new Response(
        '[{"id":9007199254740995,"title":"Расписание","status":"PUBLISHED","completedCount":12}]',
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        title: survey.title,
        completedCount: 12,
        reach: {
          uniqueRespondents: 8,
          averagePerRespondent: 1.5,
          repeatPercentage: 33.33,
          respondentsEstimated: true,
        },
        questions: [],
      }),
    )
    .mockResolvedValueOnce(exact())
    .mockResolvedValueOnce(
      new Response(
        '[{"id":9007199254740995,"title":"Расписание","status":"PUBLISHED","completedCount":12}]',
      ),
    );
  openSurveys();
  const link = await screen.findByRole('link', { name: 'Результаты опроса «Расписание»' });
  expect(link).toHaveAttribute('href', '/surveys/9007199254740995/results');
  fireEvent.click(link);
  expect(
    await screen.findByRole('heading', { name: 'Результаты опроса «Расписание»' }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'К списку опросов' }));
  expect(await screen.findByRole('table')).toBeVisible();
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    me,
    list,
    '/api/surveys/9007199254740995/results',
    me,
    list,
  ]);
  for (const index of [1, 2, 4])
    expect(new Headers(request.mock.calls[index][1]?.headers).get('X-Expected-User-Id')).toBe(id);
});

it('при несовпадении X-User-Id в контрольном /me скрывает результаты', async () => {
  const exact = (id: string) =>
    new Response('{"id":9007199254740993,"email":"one@example.org"}', {
      headers: { 'X-User-Id': id },
    });
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(exact('9007199254740993'))
    .mockResolvedValueOnce(
      Response.json({ title: 'Чужие данные', completedCount: 12, questions: [] }),
    )
    .mockResolvedValueOnce(exact('9007199254740992'));
  render(
    <MemoryRouter initialEntries={['/surveys/9007199254740995/results']}>
      <App />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить результаты');
  expect(document.body).not.toHaveTextContent('Чужие данные');
});

function checkLinks(table: HTMLElement, rows: { id: string; title: string; status: string }[]) {
  const links = within(table).getAllByRole('link');
  expect(links).toHaveLength(rows.length * 2 + rows.filter((row) => row.status !== 'DRAFT').length);
  for (const row of rows) {
    const result = within(table).getByRole('link', {
      name: 'Результаты опроса «' + row.title + '»',
    });
    expect(result).toHaveAttribute('href', '/surveys/' + row.id + '/results');
    const editor = within(table).queryByRole('link', { name: row.title });
    expect(editor).toHaveAttribute('href', '/surveys/' + row.id + '/edit');
  }
}

function mockDraftLifecycle() {
  const draft = { id: '9223372036854775807', title: 'Отзыв', status: 'DRAFT', completedCount: 0 };
  const userId = '9007199254740993';
  const account = () =>
    new Response('{"id":9007199254740993,"email":"one@example.org"}', {
      headers: { 'X-User-Id': userId },
    });
  // Сервер передаёт Long числом даже за пределами безопасных целых JavaScript.
  const numeric = (data: unknown) =>
    new Response(JSON.stringify(data).replace(JSON.stringify(draft.id), draft.id));
  const publication = () =>
    numeric({ surveyId: draft.id, status: 'DRAFT', publicId: null, publicPath: null });
  const changed = { ...draft, title: 'Отзыв о курсе' };
  const closed = { ...survey, id: '8', title: 'Итоги', status: 'CLOSED' };
  const url = list + '/' + draft.id;
  const csrf = '/api/auth/csrf';
  document.cookie = 'XSRF-TOKEN=test; path=/';
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(true);
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(account())
    .mockResolvedValueOnce(numeric([survey, draft, closed]))
    .mockResolvedValueOnce(numeric({ ...draft, description: null }))
    .mockResolvedValueOnce(publication())
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(account())
    .mockResolvedValueOnce(numeric({ ...changed, description: null }))
    .mockResolvedValueOnce(numeric([survey, changed, closed]))
    .mockResolvedValueOnce(numeric({ ...changed, description: null }))
    .mockResolvedValueOnce(publication())
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(account())
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(numeric([survey, closed]));

  return { draft, changed, closed, request, confirm, userId, url, csrf };
}
it('открывает редактор и обновляет список после изменения и удаления', async () => {
  const { draft, changed, closed, request, confirm, userId, url, csrf } = mockDraftLifecycle();
  openSurveys();
  const table = await screen.findByRole('table', { name: 'Опросы автора' });
  checkLinks(table, [survey, draft, closed]);
  const link = within(table).getByRole('link', { name: draft.title });
  expect(link).toHaveAccessibleName(draft.title);
  expect(link).toHaveAttribute('href', '/surveys/' + draft.id + '/edit');
  fireEvent.click(link);
  await screen.findByRole('button', { name: 'Опубликовать опрос' });
  fireEvent.change(await screen.findByDisplayValue(draft.title), {
    target: { value: changed.title },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }));

  const updated = await screen.findByRole('link', { name: changed.title });
  checkLinks(screen.getByRole('table', { name: 'Опросы автора' }), [survey, changed, closed]);
  expect(screen.queryByText(draft.title)).not.toBeInTheDocument();
  expect(request.mock.calls.find(([, init]) => init?.method === 'PATCH')?.[1]?.body).toBe(
    JSON.stringify({ title: changed.title, description: null }),
  );
  fireEvent.click(updated);
  await screen.findByRole('button', { name: 'Опубликовать опрос' });
  fireEvent.click(await screen.findByRole('button', { name: 'Удалить опрос' }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining(changed.title));

  const remaining = await screen.findByRole('table', { name: 'Опросы автора' });
  for (const [path, init] of request.mock.calls) {
    if (path !== list && !init?.method) continue;
    expect(init?.headers).toMatchObject({
      'X-Expected-User-Id': userId,
    });
  }
  checkLinks(remaining, [survey, closed]);
  expect(within(remaining).queryByRole('link', { name: changed.title })).not.toBeInTheDocument();
  expect(within(remaining).getByRole('link', { name: 'Закрыт' })).toHaveAttribute(
    'href',
    '/surveys/8/publication',
  );
  expect(within(remaining).getByRole('link', { name: 'Опубликован' })).toHaveAttribute(
    'href',
    '/surveys/' + survey.id + '/publication',
  );
  expect(within(remaining).queryByText(changed.title)).not.toBeInTheDocument();
  expect(within(remaining).getByText(survey.title)).toBeVisible();
  expect(within(remaining).getByText(closed.title)).toBeVisible();
  expect(request.mock.calls.map(([path, options]) => [options?.method ?? 'GET', path])).toEqual([
    ['GET', me],
    ['GET', list],
    ['GET', url],
    ['GET', url + '/publication'],
    ['GET', url + '/questions'],
    ['GET', csrf],
    ['GET', me],
    ['PATCH', url],
    ['GET', list],
    ['GET', url],
    ['GET', url + '/publication'],
    ['GET', url + '/questions'],
    ['GET', csrf],
    ['GET', me],
    ['DELETE', url],
    ['GET', list],
  ]);
});
