import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const author = { id: 8, email: 'author@example.org' };
const draft = { id: '9223372036854775807', title: 'Отзыв', description: 'О курсе' };
const api = '/api/surveys';
const url = api + '/' + draft.id;
const edit = '/surveys/' + draft.id + '/edit';
const create = '/surveys/new';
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

function signedIn() {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(author));
  vi.spyOn(globalThis, 'fetch').mockImplementation((path, options) => {
    // Кабинет может независимо запросить список до открытия редактора и после возврата.
    if (path === api && (options?.method ?? 'GET') === 'GET')
      return Promise.resolve(Response.json([]));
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
    const fields = { title, description: '  О курсе  ' };
    const saved = { ...draft, ...fields, createdAt: '2026-12-15' };
    const request = signedIn()
      .mockImplementationOnce(token)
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
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(request).toHaveBeenNthCalledWith(3, api, {
      method: 'POST',
      signal: expect.any(AbortSignal),
      body: JSON.stringify(fields),
      headers: { 'Content-Type': 'application/json', 'X-XSRF-TOKEN': 'new+token' },
    });
    finish(Response.json(saved, { status: 201 }));
    expect(await screen.findByDisplayValue(title)).toBeVisible();
    expect(await screen.findByRole('button', { name: 'Сохранить изменения' })).toBeEnabled();
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/auth/me', csrf, api, url]);
  });

  it.each([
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
      .mockResolvedValueOnce(Response.json(draft, { status: 201 }))
      .mockResolvedValueOnce(failure(500))
      .mockResolvedValueOnce(Response.json(draft));
    await startCreate();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить опрос');
    click('Повторить загрузку');
    expect(await screen.findByDisplayValue(draft.title)).toBeVisible();
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/auth/me', csrf, api, url, url]);
  });
});

describe('изменение и удаление', () => {
  it('по прямому адресу читает черновик, очищает описание и сохраняет оба поля', async () => {
    const fields = { title: 'Новый опрос', description: null };
    const request = signedIn()
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(Response.json({ ...draft, ...fields }));
    open(edit);
    change(await screen.findByDisplayValue(draft.title), '  Новый опрос  ');
    change(screen.getByDisplayValue(draft.description), '');
    click('Сохранить изменения');
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    expect(request).toHaveBeenNthCalledWith(2, url, {
      signal: expect.any(AbortSignal),
      cache: 'no-store',
    });
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/auth/me', url, csrf, url]);
    expect(request).toHaveBeenLastCalledWith(url, {
      method: 'PATCH',
      signal: expect.any(AbortSignal),
      body: JSON.stringify(fields),
      headers: { 'Content-Type': 'application/json', 'X-XSRF-TOKEN': 'new+token' },
    });
  });

  it('при отмене удаления сохраняет ввод, после подтверждения удаляет и возвращается', async () => {
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const request = signedIn()
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(empty());
    open(edit);
    change(await screen.findByDisplayValue(draft.title), 'Несохранённое');
    click('Удалить опрос');
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(draft.title));
    expect(screen.getByDisplayValue('Несохранённое')).toBeVisible();
    expect(request).toHaveBeenCalledTimes(2);
    click('Удалить опрос');
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/auth/me', url, csrf, url]);
    expect(request).toHaveBeenLastCalledWith(url, {
      method: 'DELETE',
      signal: expect.any(AbortSignal),
      body: undefined,
      headers: { 'X-XSRF-TOKEN': 'new+token' },
    });
  });

  it('не подтверждает удаление при ошибке и не повторяет DELETE', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const request = signedIn()
      .mockResolvedValueOnce(Response.json(draft))
      .mockImplementationOnce(token)
      .mockResolvedValueOnce(failure(500));
    open(edit);
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить опрос' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подтвердить удаление');
    expect(screen.getByRole('button', { name: 'Удалить опрос' })).toBeEnabled();
    expect(request).toHaveBeenCalledTimes(4);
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
      if (step === 'запись') request.mockImplementationOnce(token);
      request.mockResolvedValueOnce(failure(401));
      if (step === 'чтение') open(edit);
      else await startCreate();
      expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
      expect(screen.queryByText(author.email)).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Название опроса')).not.toBeInTheDocument();
      expect(request).toHaveBeenCalledTimes(step === 'запись' ? 3 : 2);
    },
  );

  it('после ухода во время /csrf не отправляет POST', async () => {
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
        .mockResolvedValueOnce(failure(status));
      await startCreate();
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(screen.getByDisplayValue(draft.title)).toBeVisible();
      expect(document.body).not.toHaveTextContent('internal-host');
      expect(screen.getByRole('button', { name: 'Создать черновик' })).toBeEnabled();
      expect(request).toHaveBeenCalledTimes(3);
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
