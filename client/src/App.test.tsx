import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

// Здесь проверяем последовательность запросов авторизации. Список проверяется в App.surveys.test.tsx.
vi.mock('./api/surveys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/surveys')>()),
  fetchSurveys: async () => [],
}));

const user = { id: 1, email: 'author@example.org' };
const credentials = { email: user.email, password: ' test-password ' };
const guest = () => new Response(null, { status: 401 });
const empty = () => new Response(null, { status: 204 });

function csrf(token: string) {
  document.cookie = `XSRF-TOKEN=${encodeURIComponent(token)}; path=/`;
  return empty();
}

function clearCsrf() {
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
}

afterEach(clearCsrf);

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

async function submit(label = 'Войти') {
  const email = await screen.findByLabelText('Электронная почта');
  fireEvent.change(email, { target: { value: credentials.email } });
  fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: credentials.password } });
  fireEvent.click(screen.getByRole('button', { name: label }));
}

function expectPrivatePageHidden() {
  expect(screen.queryByText('Мои опросы')).not.toBeInTheDocument();
  expect(screen.queryByText(user.email)).not.toBeInTheDocument();
}

describe('проверка сессии', () => {
  it('дочитывает ответ гостевой сессии до показа формы входа', async () => {
    const response = Response.json(
      { code: 'UNAUTHORIZED', message: 'Требуется вход в систему' },
      { status: 401 },
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
    renderAt('/surveys');
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expect(response.bodyUsed).toBe(true);
    expectPrivatePageHidden();
  });

  it('показывает статус БД на главной независимо от ошибки проверки сессии', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) =>
      path === '/api/health'
        ? Response.json({ status: 'UP', database: 'PostgreSQL' })
        : new Response(null, { status: 500 }),
    );
    renderAt('/');
    expect(await screen.findByText(/PostgreSQL/)).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить сессию');
    expect(screen.getByRole('link', { name: 'Главная' })).toBeInTheDocument();
    expectPrivatePageHidden();
  });

  it.each([
    ['/surveys', 'Вход'],
    ['/login', 'Вход'],
    ['/register', 'Регистрация'],
    ['/unknown', 'Страница не найдена'],
  ])('для гостя по адресу %s открывает «%s»', async (path, heading) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(guest());
    renderAt(path);
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    expectPrivatePageHidden();
  });

  it('после перезагрузки ждёт /me, при ошибке закрывает доступ до повторной проверки', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(Response.json(user));
    renderAt('/surveys');
    expect(screen.getByRole('status')).toHaveTextContent('Проверяем сессию');
    expectPrivatePageHidden();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expectPrivatePageHidden();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeInTheDocument();
    expect(screen.getByText(user.email)).toBeInTheDocument();
    expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me', '/api/auth/me']);
  });

  it('отклоняет ответ 200 без данных пользователя', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
    renderAt('/surveys');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expectPrivatePageHidden();
  });
});

describe('регистрация и вход', () => {
  it('не подтверждает вход при некорректном теле ответа /login с кодом 200', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockImplementationOnce(async () => csrf('guest'))
      .mockResolvedValueOnce(Response.json({}));
    renderAt('/login');
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось проверить данные пользователя',
    );
    expectPrivatePageHidden();
  });

  it('регистрирует без автовхода и открывает чистую форму по ссылке', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockImplementationOnce(async () => csrf('abc+='))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    renderAt('/login');
    fireEvent.click(await screen.findByRole('link', { name: 'Зарегистрироваться' }));
    await submit('Зарегистрироваться');
    expect(await screen.findByRole('heading', { name: 'Аккаунт создан' })).toBeInTheDocument();
    expect(request).toHaveBeenNthCalledWith(2, '/api/auth/csrf', { cache: 'no-store' });
    expect(request).toHaveBeenNthCalledWith(3, '/api/auth/register', {
      method: 'POST',
      headers: { 'X-XSRF-TOKEN': 'abc+=', 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    });
    expect(request).toHaveBeenCalledTimes(3);
    expectPrivatePageHidden();
    fireEvent.click(screen.getByRole('link', { name: 'Войти' }));
    expect(await screen.findByLabelText('Пароль')).toHaveValue('');
  });

  it.each([
    ['/register', 400, 'Проверьте пароль.'],
    ['/register', 409, 'Почта уже занята.'],
    ['/login', 401, 'Неверная почта или пароль.'],
    ['/login', 403, 'Обновите страницу.'],
  ] as const)(
    'показывает ошибку %s %i и разрешает повторить запрос',
    async (path, status, message) => {
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(guest())
        .mockImplementationOnce(async () => csrf('one'))
        .mockResolvedValueOnce(Response.json({ code: 'ERROR', message }, { status }));
      renderAt(path);
      await submit(path === '/login' ? 'Войти' : 'Зарегистрироваться');
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(screen.getByRole('button')).toBeEnabled();
      expectPrivatePageHidden();
    },
  );

  it('без cookie не отправляет пароль', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockResolvedValueOnce(empty());
    renderAt('/login');
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(/cookie/);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('не открывает опросы после /me 401 и не возвращает предупреждение при новом входе на форму', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockImplementationOnce(async () => csrf('one'))
      .mockResolvedValueOnce(Response.json(user))
      .mockResolvedValueOnce(guest());
    renderAt('/login');
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подтвердить вход');
    expectPrivatePageHidden();
    fireEvent.click(screen.getByRole('link', { name: 'Зарегистрироваться' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Войти' }));
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expectPrivatePageHidden();
  });
});

describe('CSRF при смене сессии', () => {
  it('при немедленном входе после выхода запрашивает один новый токен и ждёт его до POST', async () => {
    let issueToken!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      issueToken = resolve;
    });
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(user))
      .mockImplementationOnce(async () => csrf('session'))
      .mockImplementationOnce(async () => {
        clearCsrf();
        return empty();
      })
      .mockReturnValueOnce(pending)
      .mockImplementationOnce(async () => {
        clearCsrf();
        return Response.json(user);
      })
      .mockResolvedValueOnce(Response.json(user));

    renderAt('/surveys');
    fireEvent.click(await screen.findByRole('button', { name: 'Выйти' }));
    await submit();
    expect(document.cookie).not.toContain('XSRF-TOKEN=');
    expect(request).toHaveBeenCalledTimes(4);
    expect(request).toHaveBeenLastCalledWith('/api/auth/csrf', { cache: 'no-store' });
    expect(screen.getByRole('button', { name: 'Отправляем…' })).toBeDisabled();
    issueToken(csrf('fresh'));
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeInTheDocument();
    expect(request).toHaveBeenNthCalledWith(5, '/api/auth/login', {
      method: 'POST',
      headers: { 'X-XSRF-TOKEN': 'fresh', 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    });
    expect(request).toHaveBeenCalledTimes(6);
    expect(request).toHaveBeenLastCalledWith('/api/auth/me', expect.anything());
  });

  it('после выхода скрывает данные без фонового запроса CSRF-токена', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(user))
      .mockImplementationOnce(async () => csrf('session'))
      .mockResolvedValueOnce(empty());
    renderAt('/surveys');
    fireEvent.click(await screen.findByRole('button', { name: 'Выйти' }));
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expectPrivatePageHidden();
    expect(request).toHaveBeenCalledTimes(3);
  });
});

describe('смена сессии', () => {
  it('при сбое /me после входа повторяет только проверку сессии', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockImplementationOnce(async () => csrf('guest'))
      .mockResolvedValueOnce(Response.json(user))
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(Response.json(user));
    renderAt('/login');
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить сессию');
    expectPrivatePageHidden();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeInTheDocument();
    expect(request.mock.calls.map(([url]) => url)).toEqual(
      ['me', 'csrf', 'login', 'me', 'me'].map((path) => '/api/auth/' + path),
    );
  });

  it('подтверждает вход, обновляет токен и закрывает опросы после выхода', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockImplementationOnce(async () => csrf('guest'))
      .mockResolvedValueOnce(Response.json(user))
      .mockResolvedValueOnce(Response.json(user))
      .mockImplementationOnce(async () => csrf('session'))
      .mockImplementationOnce(async () => {
        clearCsrf();
        return empty();
      });
    renderAt('/surveys');
    await submit();
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeInTheDocument();
    expect(request).toHaveBeenNthCalledWith(3, '/api/auth/login', {
      method: 'POST',
      headers: { 'X-XSRF-TOKEN': 'guest', 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    });
    expect(screen.getByText(user.email)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expectPrivatePageHidden();
    expect(request.mock.calls.map(([url]) => url)).toEqual(
      ['me', 'csrf', 'login', 'me', 'csrf', 'logout'].map((path) => '/api/auth/' + path),
    );
    expect(request).toHaveBeenNthCalledWith(6, '/api/auth/logout', {
      method: 'POST',
      headers: { 'X-XSRF-TOKEN': 'session' },
      body: undefined,
    });
    expect(document.cookie).not.toContain('XSRF-TOKEN=');
    expect(screen.getByLabelText('Пароль')).toHaveValue('');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('при ошибке выхода оставляет повторную попытку, при истёкшей сессии закрывает доступ', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(user))
      .mockImplementationOnce(async () => csrf('first'))
      .mockResolvedValueOnce(new Response('internal details', { status: 500 }))
      .mockImplementationOnce(async () => csrf('second'))
      .mockResolvedValueOnce(guest());
    renderAt('/login');
    fireEvent.click(await screen.findByRole('button', { name: 'Выйти' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Не удалось выйти');
    expect(alert).not.toHaveTextContent('internal details');
    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expectPrivatePageHidden();
  });
});
