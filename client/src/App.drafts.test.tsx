import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter, MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const author = { id: 8, login: 'author@example.org' };
const draft = { id: '9223372036854775807', title: 'Отзыв', description: 'О курсе' };
const api = '/api/surveys';
const url = api + '/' + draft.id;
const questionsUrl = url + '/questions';
const edit = '/surveys/' + draft.id + '/edit';
const create = '/surveys/new';
const me = '/api/auth/me';
const csrf = '/api/auth/csrf';
const empty = () => new Response(null, { status: 204 });
const failure = (status: number) => new Response('internal-host', { status });

function open(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function publication() {
  return new Response(
    '{"surveyId":9223372036854775807,"status":"DRAFT","publicId":null,"publicPath":null}',
  );
}
function signedIn(sideCalls?: string[]) {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(author));
  vi.spyOn(globalThis, 'fetch').mockImplementation((path, options) => {
    // Кабинет может независимо запросить список до открытия редактора и после возврата.
    if (path === api && (options?.method ?? 'GET') === 'GET')
      return Promise.resolve(Response.json([]));
    if (path === url + '/publication') return Promise.resolve(publication());
    if (path === questionsUrl && !options?.method) {
      sideCalls?.push('GET ' + questionsUrl);
      return Promise.resolve(Response.json([]));
    }
    return request(path, options);
  });
  return request;
}

async function token() {
  document.cookie = 'XSRF-TOKEN=new%2Btoken; path=/';
  return empty();
}

afterEach(() => {
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});

function change(element: HTMLElement, value: string) {
  fireEvent.change(element, { target: { value } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

async function expectEditableDraft() {
  await screen.findByRole('button', { name: 'Опубликовать опрос' });
  expect(screen.getByRole('button', { name: 'Сохранить изменения' })).toBeEnabled();
}
async function startCreate() {
  open(create);
  change(await screen.findByLabelText('Название опроса'), draft.title);
  click('Создать черновик');
}

describe('создание черновика', () => {
  it('из кабинета создаёт один черновик и открывает его по точному id', async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const title = '😀'.repeat(200);
    const fields = { title, description: '  О курсе  ', accessMode: 'OPEN' };
    const saved = { ...draft, ...fields, createdAt: '2026-12-15' };
    const request = signedIn()
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json(saved));
    open('/surveys');
    fireEvent.click(await screen.findByRole('link', { name: 'Создать опрос' }));
    const input = await screen.findByLabelText('Название опроса');
    change(input, '  ' + title + ' ');
    change(screen.getByLabelText('Описание'), fields.description);
    click('Создать черновик');
    expect(screen.getByRole('button', { name: 'Сохраняем…' })).toBeDisabled();
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
    expect(request).toHaveBeenNthCalledWith(4, api, {
      method: 'POST',
      signal: expect.any(AbortSignal),
      body: JSON.stringify(fields),
      headers: {
        'Content-Type': 'application/json',
        'X-XSRF-TOKEN': 'new+token',
        'X-Expected-User-Id': '8',
      },
    });
    finish(Response.json(saved, { status: 201 }));
    expect(await screen.findByDisplayValue(title)).toBeVisible();
    await expectEditableDraft();
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/auth/me',
      csrf,
      '/api/auth/me',
      api,
      url,
    ]);
  });

  it.each([
    ['\uFEFF', 'Укажите название опроса'],
    ['\u00a0\u202f\u2007', 'Укажите название опроса'],
    ['😀'.repeat(201), 'Сократите название до 200 символов'],
  ])('не отправляет недопустимое название #%#', async (title, message) => {
    const request = signedIn();
    open(create);
    const input = await screen.findByLabelText('Название опроса');
    change(input, title);
    click('Создать черновик');
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('после создания при сбое чтения повторяет только GET', async () => {
    const request = signedIn()
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(Response.json(draft, { status: 201 }))
      .mockResolvedValueOnce(failure(500))
      .mockResolvedValueOnce(Response.json(draft));
    await startCreate();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить опрос');
    click('Повторить загрузку');
    expect(await screen.findByDisplayValue(draft.title)).toBeVisible();
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/auth/me',
      csrf,
      '/api/auth/me',
      api,
      url,
      url,
    ]);
  });
});

describe('настройки прохождения', () => {
  it('показывает N, блокирует ошибочный ввод и явно снимает ограничение', async () => {
    const request = signedIn()
      .mockResolvedValueOnce(Response.json({ ...draft, attemptLimit: 2 }))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(Response.json({ ...draft, attemptLimit: null }));
    open(edit);
    await expectEditableDraft();
    const count = await screen.findByLabelText('Число прохождений');
    expect(count).toHaveValue('2');
    change(count, '0');
    click('Сохранить изменения');
    expect(count).toBeInvalid();
    expect(request).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('radio', { name: 'Без ограничения' }));
    click('Сохранить изменения');
    await screen.findByRole('heading', { name: 'Мои опросы' });
    expect(request).toHaveBeenLastCalledWith(
      url,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          title: draft.title,
          description: draft.description,
          attemptLimit: null,
        }),
      }),
    );
  });
  it('показывает сохранённый режим и отправляет смену доступа', async () => {
    const request = signedIn()
      .mockResolvedValueOnce(Response.json({ ...draft, accessMode: 'AUTHENTICATED' }))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(Response.json({ ...draft, accessMode: 'OPEN' }));
    open(edit);
    expect(await screen.findByRole('radio', { name: 'Только для авторизованных' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Открытый' }));
    click('Сохранить изменения');
    expect(screen.getByRole('radio', { name: 'Открытый' })).toBeDisabled();
    await screen.findByRole('heading', { name: 'Мои опросы' });
    expect(request).toHaveBeenLastCalledWith(
      url,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          title: draft.title,
          description: draft.description,
          accessMode: 'OPEN',
        }),
      }),
    );
  });
});
describe('изменение', () => {
  it('по прямому адресу читает черновик, очищает описание и сохраняет оба поля', async () => {
    const fields = { title: 'Новый опрос', description: null };
    const request = signedIn()
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(Response.json({ ...draft, ...fields }));
    open(edit);
    await screen.findByRole('button', { name: 'Опубликовать опрос' });
    change(await screen.findByDisplayValue(draft.title), '  Новый опрос  ');
    change(screen.getByDisplayValue(draft.description), '');
    click('Сохранить изменения');
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    expect(request).toHaveBeenNthCalledWith(2, url, {
      signal: expect.any(AbortSignal),
      cache: 'no-store',
    });
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/auth/me',
      url,
      csrf,
      '/api/auth/me',
      url,
    ]);
    expect(request).toHaveBeenLastCalledWith(url, {
      method: 'PATCH',
      signal: expect.any(AbortSignal),
      body: JSON.stringify(fields),
      headers: {
        'Content-Type': 'application/json',
        'X-XSRF-TOKEN': 'new+token',
        'X-Expected-User-Id': '8',
      },
    });
  });
});

describe('удаление и возврат', () => {
  it('при отмене удаления сохраняет ввод, после подтверждения удаляет и возвращается', async () => {
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const request = signedIn()
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(empty());
    open(edit);
    await screen.findByRole('button', { name: 'Опубликовать опрос' });
    change(await screen.findByDisplayValue(draft.title), 'Несохранённое');
    click('Удалить опрос');
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(draft.title));
    expect(screen.getByDisplayValue('Несохранённое')).toBeVisible();
    expect(request).toHaveBeenCalledTimes(2);
    click('Удалить опрос');
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/auth/me',
      url,
      csrf,
      '/api/auth/me',
      url,
    ]);
    expect(request).toHaveBeenLastCalledWith(url, {
      method: 'DELETE',
      signal: expect.any(AbortSignal),
      body: undefined,
      headers: { 'X-XSRF-TOKEN': 'new+token', 'X-Expected-User-Id': '8' },
    });
  });

  it('не подтверждает удаление при ошибке и не повторяет DELETE', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const request = signedIn()
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(failure(500));
    open(edit);
    await screen.findByRole('button', { name: 'Опубликовать опрос' });
    click('Удалить опрос');
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подтвердить удаление');
    expect(screen.getByRole('button', { name: 'Удалить опрос' })).toBeEnabled();
    expect(request).toHaveBeenCalledTimes(5);
  });

  it('при возврате к списку отменяет незавершённое чтение', async () => {
    const request = signedIn().mockReturnValueOnce(new Promise<Response>(() => {}));
    open(edit);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('link', { name: 'К списку опросов' }));
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('доступ к редактору', () => {
  it.each([create, edit])('не открывает %s гостю', async (path) => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(failure(401));
    open(path);
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(['чтение', 'получение CSRF', 'запись'])(
    'закрывает редактор при 401 (%s)',
    async (step) => {
      const request = signedIn();
      if (step === 'запись')
        request.mockImplementationOnce(token).mockResolvedValueOnce(Response.json(author));
      request.mockResolvedValueOnce(failure(401));
      if (step === 'чтение') open(edit);
      else await startCreate();
      expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
      expect(screen.queryByText(author.login)).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Название опроса')).not.toBeInTheDocument();
      expect(request).toHaveBeenCalledTimes(step === 'запись' ? 4 : 2);
    },
  );

  it('при задержке CSRF сохраняет ввод после отмены ухода и открывает созданный черновик', async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const request = signedIn()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(Response.json(draft, { status: 201 }))
      .mockResolvedValueOnce(Response.json(draft));
    await startCreate();
    fireEvent.click(screen.getByRole('link', { name: 'Главная' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('несохранённые изменения'));
    expect(screen.getByDisplayValue(draft.title)).toBeVisible();
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => finish(await token()));
    expect(await screen.findByRole('button', { name: 'Сохранить вопросы' })).toBeVisible();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(request.mock.calls.map(([path, init]) => [init?.method ?? 'GET', path])).toEqual([
      ['GET', me],
      ['GET', csrf],
      ['GET', me],
      ['POST', api],
      ['GET', url],
    ]);
  });

  it('после ухода во время /csrf не отправляет POST', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    let finish!: (value: Response) => void;
    const request = signedIn().mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await startCreate();
    fireEvent.click(screen.getByRole('link', { name: 'Мои опросы' }));
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    await act(async () => finish(await token()));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('ошибки редактора', () => {
  it.each([
    [400, 'Проверьте название'],
    [403, 'Нет доступа'],
    [404, 'Опрос не найден'],
    [409, 'только черновики'],
    [500, 'Не удалось подтвердить сохранение'],
  ] as const)(
    'при %i сохраняет ввод без утечки подробностей и повтора POST',
    async (status, message) => {
      const request = signedIn()
        .mockImplementationOnce(token)
        .mockResolvedValueOnce(Response.json(author))
        .mockResolvedValueOnce(failure(status));
      await startCreate();
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(screen.getByDisplayValue(draft.title)).toBeVisible();
      expect(document.body).not.toHaveTextContent('internal-host');
      expect(screen.getByRole('button', { name: 'Создать черновик' })).toBeEnabled();
      expect(request).toHaveBeenCalledTimes(4);
    },
  );

  it('при ошибке /csrf не отправляет черновик', async () => {
    const request = signedIn().mockResolvedValueOnce(failure(500));
    await startCreate();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подготовить запрос');
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/auth/me', csrf]);
  });

  it.each([
    { ...draft, id: '2' },
    { ...draft, description: 12 },
    { ...draft, accessMode: 'UNKNOWN' },
    { ...draft, attemptLimit: 0 },
    { ...draft, id: Number.MAX_SAFE_INTEGER + 1 },
    { ...draft, title: ' ' },
  ])('не показывает ошибочные данные черновика #%#', async (data) => {
    signedIn().mockResolvedValueOnce(Response.json(data));
    open(edit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить опрос');
    expect(screen.queryByLabelText('Название опроса')).not.toBeInTheDocument();
  });

  it('не отправляет некорректный id на сервер', async () => {
    const request = signedIn();
    open('/surveys/abc/edit');
    expect(await screen.findByRole('alert')).toHaveTextContent('Опрос не найден');
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('аккаунт при записи', () => {
  const other = { id: 9, login: 'other@example.org' };

  it.each(['POST', 'PATCH', 'DELETE'])(
    'отменяет %s при смене аккаунта во время получения CSRF',
    async (method) => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      let account = author;
      const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, options) => {
        if (path === me) return Response.json(account);
        if (path === csrf) {
          account = other;
          return token();
        }
        if (path === questionsUrl) return Response.json([]);
        if (path === url + '/publication') return publication();
        if (path === url && !options?.method) return Response.json(draft);
        return failure(500);
      });
      open(method === 'POST' ? create : edit);
      if (method !== 'POST') await screen.findByRole('button', { name: 'Опубликовать опрос' });
      change(await screen.findByLabelText('Название опроса'), 'Только для А');
      click(
        method === 'POST'
          ? 'Создать черновик'
          : method === 'PATCH'
            ? 'Сохранить изменения'
            : 'Удалить опрос',
      );
      expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
      expect(screen.queryByDisplayValue('Только для А')).toBeNull();
      expect(request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
      expect(request).toHaveBeenLastCalledWith(me, {
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      });
    },
  );
});

describe('проверка идентификатора', () => {
  it.each([Number.MAX_SAFE_INTEGER + 1, '9223372036854775808', '0', '12.3'])(
    'исключает запись с неточным или неверным id %s',
    async (id) => {
      const request = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (path) =>
          path === me ? Response.json({ ...author, id }) : token(),
        );
      await startCreate();
      expect(await screen.findByRole('alert')).toHaveTextContent('проверить аккаунт');
      expect(request.mock.calls.some(([, init]) => init?.method)).toBe(false);
    },
  );

  it.each([
    failure(401),
    failure(503),
    Response.json({ ...author, id: Number.MAX_SAFE_INTEGER + 1 }),
  ])('не пишет, если повторная проверка не удалась #%#', async (response) => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(author))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(response);
    await startCreate();
    if (response.status === 401) await screen.findByRole('heading', { name: 'Вход' });
    else await screen.findByText(/Не удалось проверить аккаунт/);
    expect(request).toHaveBeenLastCalledWith(me, {
      cache: 'no-store',
      signal: expect.any(AbortSignal),
    });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('передаёт точный исходный id и закрывает редактор при 412 после сверки', async () => {
    const user = { ...author, id: '9223372036854775807' };
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(user))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(user))
      .mockResolvedValueOnce(
        Response.json({ code: 'SESSION_CHANGED', message: 'PRIVATE' }, { status: 412 }),
      );
    await startCreate();
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
    expect(request.mock.calls[3][1]?.headers).toMatchObject({ 'X-Expected-User-Id': user.id });
    expect(request).toHaveBeenCalledTimes(4);
    expect(screen.queryByDisplayValue(draft.title)).toBeNull();
    expect(document.body).not.toHaveTextContent('PRIVATE');
  });
});

function fillFirstQuestion(text: string, first: string, second: string) {
  click('Добавить вопрос');
  change(screen.getByRole('textbox', { name: 'Текст вопроса' }), text);
  change(screen.getByRole('textbox', { name: 'Вариант 1' }), first);
  change(screen.getByRole('textbox', { name: 'Вариант 2' }), second);
}

describe('совместный редактор: загрузка вопросов и сохранение обеих форм', () => {
  it('загружает вопросы после чтения черновика и не уходит при сохранении названия с несохранённым вопросом', async () => {
    const sideCalls: string[] = [];
    const created = {
      id: 10,
      type: 'SINGLE_CHOICE',
      text: 'Вопрос опроса',
      options: [
        { id: 100, text: 'Да' },
        { id: 101, text: 'Нет' },
      ],
    };
    const request = signedIn(sideCalls)
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(
        Response.json({ ...draft, title: 'Обновлённый', accessMode: 'AUTHENTICATED' }),
      )
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(created, { status: 201 }));

    open(edit);
    const titleInput = await screen.findByDisplayValue(draft.title);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    expect(sideCalls).toContain(`GET ${questionsUrl}`);

    change(titleInput, 'Обновлённый');
    fillFirstQuestion('Вопрос опроса', 'Да', 'Нет');
    click('Сохранить только настройки');

    expect(
      await screen.findByText('Название и описание сохранены. Сохраните вопросы перед выходом.'),
    ).toBeVisible();
    expect(screen.getByDisplayValue('Вопрос опроса')).toBeVisible();
    // В другой вкладке режим изменился до сохранения названия.
    expect(screen.getByRole('radio', { name: 'Только для авторизованных' })).toBeChecked();
    expect(screen.queryByRole('heading', { name: 'Мои опросы' })).not.toBeInTheDocument();

    click('Сохранить вопросы');
    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
    expect(request.mock.calls.some(([p, init]) => p === url && init?.method === 'PATCH')).toBe(
      true,
    );
    expect(
      request.mock.calls.some(([p, init]) => p === questionsUrl && init?.method === 'POST'),
    ).toBe(true);
  });

  it('не загружает вопросы при ошибочном чтении черновика', async () => {
    const sideCalls: string[] = [];
    signedIn(sideCalls).mockResolvedValueOnce(Response.json({ ...draft, title: ' ' }));
    open(edit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить опрос');
    expect(sideCalls).toEqual([]);
  });
});

describe('совместный редактор: отложенный POST, частичный отказ и отмена ухода/удаления', () => {
  it('при отложенном POST вопроса блокирует кнопки черновика и спрашивает при уходе', async () => {
    let finishPost!: (value: Response) => void;
    const pendingPost = new Promise<Response>((resolve) => {
      finishPost = resolve;
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    signedIn()
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockReturnValueOnce(pendingPost);

    open(edit);
    await screen.findByDisplayValue(draft.title);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    fillFirstQuestion('Долгий вопрос', 'А', 'Б');
    click('Сохранить вопросы');

    await screen.findByRole('button', { name: 'Сохраняем вопросы…' });
    expect(screen.getByRole('button', { name: 'Сохранить изменения' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Удалить опрос' })).toBeDisabled();

    fireEvent.click(screen.getByRole('link', { name: 'К списку опросов' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('несохранённые изменения'));
    expect(screen.getByDisplayValue('Долгий вопрос')).toBeVisible();

    finishPost(
      Response.json(
        {
          id: 10,
          type: 'SINGLE_CHOICE',
          text: 'Долгий вопрос',
          options: [
            { id: 100, text: 'А' },
            { id: 101, text: 'Б' },
          ],
        },
        { status: 201 },
      ),
    );
    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Сохранить изменения' })).toBeEnabled(),
    );
  });

  it('после отказа сохранения вопросов остаётся на странице и при отмене удаления сохраняет ввод', async () => {
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false);
    signedIn()
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(failure(500))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json(author))
      .mockResolvedValueOnce(Response.json({ ...draft, title: 'Правленное' }));

    open(edit);
    const titleInput = await screen.findByDisplayValue(draft.title);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    fillFirstQuestion('Недосохранённый вопрос', 'Да', 'Нет');
    click('Сохранить вопросы');

    expect(await screen.findByRole('alert')).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Сохранить изменения' })).toBeEnabled(),
    );
    change(titleInput, 'Правленное');
    click('Сохранить только настройки');
    expect(
      await screen.findByText('Название и описание сохранены. Сохраните вопросы перед выходом.'),
    ).toBeVisible();

    click('Удалить опрос');
    fireEvent.click(screen.getByRole('link', { name: 'К списку опросов' }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.getByDisplayValue('Недосохранённый вопрос')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Мои опросы' })).not.toBeInTheDocument();
  });
});

const safeDraft = { id: '42', title: 'Опрос', description: 'Описание' };
function mockSafeEditor(overrides: {
  questions?: () => Promise<Response>;
  patchDraft?: () => Promise<Response>;
  postOption?: () => Promise<Response>;
  postQuestion?: () => Promise<Response>;
}) {
  const routes: Record<string, (() => Promise<Response>) | undefined> = {
    'GET /api/surveys': async () => Response.json([]),
    'GET /api/auth/me': async () => Response.json(author),
    [`GET ${csrf}`]: token,
    'GET /api/surveys/42/publication': async () =>
      Response.json({ surveyId: 42, status: 'DRAFT', publicId: null, publicPath: null }),
    'GET /api/surveys/42': async () => Response.json(safeDraft),
    'PATCH /api/surveys/42': overrides.patchDraft,
    'POST /api/surveys/42/questions/10/options': overrides.postOption,
    'GET /api/surveys/42/questions': overrides.questions ?? (async () => Response.json([])),
    'POST /api/surveys/42/questions': overrides.postQuestion,
  };
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const handler = routes[`${init?.method ?? 'GET'} ${String(input)}`];
    return handler ? handler() : new Response(null, { status: 404 });
  });
}

describe('защита несохранённого ввода при внутренних переходах', () => {
  it('защищает ввод на /edit для обеих ссылок на список, «Создать опрос», «Главная» и возврата назад', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    mockSafeEditor({});
    window.history.pushState(null, '', '/surveys');
    window.history.pushState(null, '', '/surveys/42/edit');
    render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    );

    const titleInput = await screen.findByDisplayValue('Опрос');
    await screen.findByRole('button', { name: 'Добавить вопрос' });
    change(titleInput, 'Правленный заголовок');
    fillFirstQuestion('Несохранённый вопрос', 'Да', 'Нет');

    for (const linkName of ['К списку опросов', 'Мои опросы', 'Создать опрос', 'Главная']) {
      fireEvent.click(screen.getByRole('link', { name: linkName }));
      expect(screen.getByDisplayValue('Правленный заголовок')).toBeVisible();
      expect(screen.getByDisplayValue('Несохранённый вопрос')).toBeVisible();
    }
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(confirm).toHaveBeenCalledTimes(5);
    expect(screen.getByDisplayValue('Несохранённый вопрос')).toBeVisible();

    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('link', { name: 'Мои опросы' }));
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
  });

  it('защищает несохранённый ввод на странице создания /surveys/new и отпускает при подтверждении', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    signedIn();
    window.history.pushState(null, '', '/surveys');
    window.history.pushState(null, '', '/surveys/new');
    render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    );

    const titleInput = await screen.findByLabelText('Название опроса');
    change(titleInput, 'Черновик в работе');

    fireEvent.click(screen.getByRole('link', { name: 'К списку опросов' }));
    fireEvent.click(screen.getByRole('link', { name: 'Мои опросы' }));
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(screen.getByDisplayValue('Черновик в работе')).toBeVisible();

    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('link', { name: 'Мои опросы' }));
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
  });
});

const first = {
  id: 10,
  type: 'SINGLE_CHOICE',
  text: 'Q1',
  options: [
    { id: 100, text: 'А' },
    { id: 101, text: 'Б' },
  ],
};

async function saveTitleAndCheckConflict(local: string) {
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Сохранить изменения' })).toBeEnabled(),
  );
  change(screen.getByDisplayValue(safeDraft.title), 'Новый заголовок');
  click('Сохранить только настройки');
  expect(
    await screen.findByText('Название и описание сохранены. Сохраните вопросы перед выходом.'),
  ).toBeVisible();
  expect(screen.getByDisplayValue(local)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
  click('Сохранить вопросы');
  click('Загрузить с сервера');
  const accept = await screen.findByRole('button', { name: 'Принять версию с сервера' });
  expect(screen.getByDisplayValue(local)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
  fireEvent.click(accept);
  expect(screen.queryByDisplayValue(local)).not.toBeInTheDocument();
  expect(screen.getByDisplayValue('Новый заголовок')).toBeVisible();
  expect(screen.getByDisplayValue('Q1')).toBeVisible();
}

describe('совместный редактор после HTTP 500 при создании', () => {
  it('после POST Q2 и неизменного GET не дублирует Q2 и сохраняет Q3 до явной замены', async () => {
    const postQuestion = vi
      .fn()
      .mockResolvedValueOnce(Response.json(first, { status: 201 }))
      .mockResolvedValueOnce(failure(500));
    const questions = vi.fn(async () =>
      Response.json(postQuestion.mock.calls.length ? [first] : []),
    );
    const request = mockSafeEditor({
      questions,
      postQuestion,
      patchDraft: async () => Response.json({ ...safeDraft, title: 'Новый заголовок' }),
    });
    open('/surveys/42/edit');
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    for (const text of ['Q1', 'Q2', 'Q3']) {
      click('Добавить вопрос');
      const group = within(screen.getByRole('group', { name: 'Вопрос ' + text.slice(1) }));
      change(group.getByRole('textbox', { name: 'Текст вопроса' }), text);
      change(group.getByRole('textbox', { name: 'Вариант 1' }), 'А');
      change(group.getByRole('textbox', { name: 'Вариант 2' }), 'Б');
    }
    click('Сохранить вопросы');
    expect(await screen.findByRole('alert')).toHaveTextContent('Запись ещё может зафиксироваться');
    expect(questions).toHaveBeenCalledTimes(3);
    expect(screen.getByDisplayValue('Q2')).toBeVisible();
    await saveTitleAndCheckConflict('Q3');
    expect(screen.queryByDisplayValue('Q2')).not.toBeInTheDocument();
    expect(
      request.mock.calls
        .filter(([, init]) => init?.method === 'POST')
        .map(([, init]) => JSON.parse(String(init?.body)).text),
    ).toEqual(['Q1', 'Q2']);
  });

  it('после POST варианта и изменения списка на сервере сохраняет локальный вариант до явной замены', async () => {
    const changed = { ...first, options: [...first.options, { id: 102, text: 'Серверный' }] };
    const postOption = vi.fn(async () => failure(500));
    const questions = vi.fn(async () =>
      Response.json([postOption.mock.calls.length ? changed : first]),
    );
    mockSafeEditor({
      questions,
      postOption,
      patchDraft: async () => Response.json({ ...safeDraft, title: 'Новый заголовок' }),
    });
    open('/surveys/42/edit');
    await screen.findByDisplayValue('Q1');
    click('Добавить вариант');
    change(screen.getByRole('textbox', { name: 'Вариант 3' }), 'Локальный');
    click('Сохранить вопросы');
    expect(await screen.findByRole('alert')).toHaveTextContent('список на сервере изменился');
    expect(questions).toHaveBeenCalledTimes(3);
    await saveTitleAndCheckConflict('Локальный');
    expect(screen.getByDisplayValue('Серверный')).toBeVisible();
    expect(postOption).toHaveBeenCalledTimes(1);
  });
});

describe('история редактора', () => {
  function openEditor() {
    mockSafeEditor({});
    window.history.replaceState({ idx: 0 }, '', '/');
    window.history.pushState({ idx: 1 }, '', '/surveys');
    window.history.pushState({ idx: 2 }, '', '/surveys/42/edit');
    render(
      <BrowserRouter>
        <App />
      </BrowserRouter>,
    );
  }

  it('при отмене go(-2) восстанавливает адрес и ввод, при согласии открывает выбранную запись', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    openEditor();
    change(await screen.findByDisplayValue('Опрос'), 'Новый текст');
    await screen.findByRole('button', { name: 'Добавить вопрос' });
    fillFirstQuestion('Сохранить меня', 'Да', 'Нет');
    act(() => window.history.go(-2));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(window.location.pathname).toBe('/surveys/42/edit'));
    expect(window.history.state.idx).toBe(2);
    expect(screen.getByDisplayValue('Новый текст')).toBeVisible();
    expect(screen.getByDisplayValue('Сохранить меня')).toBeVisible();
    confirm.mockReturnValue(true);
    act(() => window.history.go(-2));
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    await waitFor(() =>
      expect(screen.queryByDisplayValue('Сохранить меня')).not.toBeInTheDocument(),
    );
    expect(confirm).toHaveBeenCalledTimes(2);
    act(() => window.history.forward());
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    expect(window.location.pathname).toBe('/surveys');
  });

  it('после возврата исходного заголовка один шаг назад ведёт к списку, вперёд к редактору', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    openEditor();
    const title = await screen.findByDisplayValue('Опрос');
    change(title, 'Изменённый');
    change(title, 'Опрос');
    act(() => window.history.back());
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    act(() => window.history.forward());
    expect(await screen.findByDisplayValue('Опрос')).toBeVisible();
    expect(confirm).not.toHaveBeenCalled();
  });
});
