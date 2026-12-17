import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

// Здесь проверяем последовательность запросов авторизации. Список проверяется в App.surveys.test.tsx.
vi.mock('./api/surveys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/surveys')>()),
  fetchSurveys: async () => [],
}));

const user = { id: 1, login: 'author@example.org' };
const credentials = { login: user.login, password: ' test-password ' };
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
  const login = await screen.findByLabelText('Логин');
  fireEvent.change(login, { target: { value: credentials.login } });
  fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: credentials.password } });
  fireEvent.click(screen.getByRole('button', { name: label }));
}

function interruptedResponse(status: number) {
  const response = new Response(null, { status });
  vi.spyOn(response, 'json').mockRejectedValue(new TypeError('internal-host'));
  return response;
}

function expectPrivatePageHidden() {
  expect(screen.queryByText('Мои опросы')).not.toBeInTheDocument();
  expect(screen.queryByText(user.login)).not.toBeInTheDocument();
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
    expect(await screen.findByText('Допустим.')).toBeInTheDocument();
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
    expect(screen.getByText(user.login)).toBeInTheDocument();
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
    ['/register', 400, 'VALIDATION_ERROR', 'Укажите логин'],
    ['/register', 400, 'VALIDATION_ERROR', 'Логин должен быть не длиннее 255 символов'],
    ['/register', 400, 'VALIDATION_ERROR', 'Уберите управляющие символы из логина'],
    ['/register', 409, 'LOGIN_TAKEN', 'Этот логин уже занят'],
    ['/login', 401, 'BAD_CREDENTIALS', 'Неверный логин или пароль'],
    ['/login', 403, 'CSRF_INVALID', 'Сессия устарела. Обновите страницу и повторите действие'],
    ['/login', 403, 'FORBIDDEN', 'Недостаточно прав для этого действия'],
    ['/login', 404, 'NOT_FOUND', 'Ресурс не найден'],
  ] as const)(
    'показывает ошибку %s %i %s и разрешает повторить запрос',
    async (path, status, code, message) => {
      const request = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(guest())
        .mockImplementationOnce(async () => csrf('one'))
        .mockResolvedValueOnce(Response.json({ code, message }, { status }));
      renderAt(path);
      await submit(path === '/login' ? 'Войти' : 'Зарегистрироваться');
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      if (path === '/register')
        expect(screen.getByLabelText('Логин')).toHaveAccessibleErrorMessage(message);
      else expect(screen.getByLabelText('Пароль')).toHaveAccessibleDescription(message);
      expect(
        screen.getByRole('button', { name: path === '/login' ? 'Войти' : 'Зарегистрироваться' }),
      ).toBeEnabled();
      expect(request).toHaveBeenCalledTimes(3);
      expectPrivatePageHidden();
    },
  );
});

describe('сбои при отправке формы', () => {
  it.each([
    ['/login', 'Войти'],
    ['/register', 'Зарегистрироваться'],
  ])('при 500 на %s не повторяет POST и не запрашивает /me', async (path, label) => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockImplementationOnce(async () => csrf('one'))
      .mockResolvedValueOnce(
        Response.json(
          { code: 'INTERNAL_ERROR', message: 'Ошибка БД на internal-host' },
          { status: 500 },
        ),
      );
    renderAt(path);
    await submit(label);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('HTTP 500');
    expect(alert).not.toHaveTextContent('internal-host');
    expect(screen.getByRole('button', { name: label })).toBeEnabled();
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/me',
      '/api/auth/csrf',
      '/api/auth' + path,
    ]);
    expectPrivatePageHidden();
  });

  it.each([
    [
      'неизвестный код',
      () =>
        Response.json({ code: 'OTHER', message: 'Ошибка БД на internal-host' }, { status: 403 }),
      'неожиданный ответ',
    ],
    ['неверный JSON ошибки', () => new Response('{"code":', { status: 401 }), 'неожиданный ответ'],
    [
      'неверный JSON пользователя',
      () => new Response('{'),
      'Не удалось проверить данные пользователя',
    ],
    [
      'разрыв соединения',
      () => {
        throw new TypeError('internal-host');
      },
      'Проверьте подключение',
    ],
    ['обрыв при чтении пользователя', () => interruptedResponse(200), 'Проверьте подключение'],
    ['обрыв при чтении ошибки', () => interruptedResponse(400), 'Проверьте подключение'],
  ] as const)('при входе обрабатывает %s без раскрытия деталей', async (_, result, expected) => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockImplementationOnce(async () => csrf('one'))
      .mockImplementationOnce(async () => result());
    renderAt('/login');
    await submit();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(expected);
    expect(alert).not.toHaveTextContent('internal-host');
    expect(screen.getByRole('button', { name: 'Войти' })).toBeEnabled();
    expect(request).toHaveBeenCalledTimes(3);
    expectPrivatePageHidden();
  });
});

describe('получение CSRF перед отправкой пароля', () => {
  it('при сбое /csrf не отправляет пароль даже при наличии старой cookie', async () => {
    csrf('old');
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(guest())
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    renderAt('/login');
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 500');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith('/api/auth/csrf', { cache: 'no-store' });
    expect(screen.getByRole('button', { name: 'Войти' })).toBeEnabled();
  });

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
});

describe('подтверждение входа', () => {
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
    expect(screen.getByText(user.login)).toBeInTheDocument();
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
    const expired = Response.json(
      { code: 'UNAUTHORIZED', message: 'Требуется вход в систему' },
      { status: 401 },
    );
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(user))
      .mockImplementationOnce(async () => csrf('first'))
      .mockResolvedValueOnce(new Response('internal details', { status: 500 }))
      .mockResolvedValueOnce(Response.json({ status: 'UP', database: 'PostgreSQL' }))
      .mockImplementationOnce(async () => csrf('second'))
      .mockResolvedValueOnce(expired);
    renderAt('/surveys');
    fireEvent.click(await screen.findByRole('button', { name: 'Выйти' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Не удалось выйти');
    expect(alert).toHaveTextContent('HTTP 500');
    expect(alert).not.toHaveTextContent('internal details');
    fireEvent.click(screen.getByRole('link', { name: 'Главная' }));
    expect(await screen.findByText('Допустим.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось выйти');
    expect(request).toHaveBeenCalledTimes(4);
    fireEvent.click(within(screen.getByRole('main')).getByRole('link', { name: 'Мои опросы' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Выйти' }));
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expect(expired.bodyUsed).toBe(true);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expectPrivatePageHidden();
  });
});

it('с главной гость переходит ко входу', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) =>
    path === '/api/health' ? Response.json({ status: 'UP', database: 'PostgreSQL' }) : guest(),
  );
  renderAt('/');
  fireEvent.click(await screen.findByRole('link', { name: 'Войти' }));
  expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
  expect(screen.getByLabelText('Логин')).toHaveAttribute('type', 'text');
});

it('привязывает каждую ошибку к своему полю и разрешает исправление', async () => {
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(guest())
    .mockImplementationOnce(async () => csrf('one'))
    .mockResolvedValueOnce(
      Response.json(
        { code: 'VALIDATION_ERROR', message: 'Укажите логин; Укажите пароль.' },
        { status: 400 },
      ),
    );
  renderAt('/register');
  await submit('Зарегистрироваться');
  expect(await screen.findByText('Укажите логин')).toHaveAttribute('role', 'alert');
  expect(screen.getByText('Укажите пароль')).toHaveAttribute('role', 'alert');
  expect(screen.getByLabelText('Пароль')).toHaveAccessibleErrorMessage('Укажите пароль');
  expect(screen.getByRole('button', { name: 'Зарегистрироваться' })).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Логин'), { target: { value: 'Анна' } });
  expect(screen.queryByText('Укажите логин')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Пароль')).toHaveAccessibleErrorMessage('Укажите пароль');
  expect(request).toHaveBeenCalledTimes(3);
  expectPrivatePageHidden();
});

it('для длинного пароля показывает одну ошибку и сохраняет всю кириллицу', async () => {
  const password = 'я'.repeat(80);
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(guest())
    .mockImplementationOnce(async () => csrf('one'))
    .mockResolvedValueOnce(
      Response.json(
        {
          code: 'VALIDATION_ERROR',
          message:
            'Пароль должен содержать от 8 до 72 символов; Пароль слишком длинный: используйте до 36 символов кириллицы или до 72 латинских',
        },
        { status: 400 },
      ),
    );
  renderAt('/register');
  const input = await screen.findByLabelText('Пароль');
  fireEvent.change(screen.getByLabelText('Логин'), { target: { value: user.login } });
  fireEvent.change(input, { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Зарегистрироваться' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /^Сократите пароль до 36 букв кириллицы или 72 латинских\.$/,
  );
  expect(input).toHaveValue(password);
  expect(request.mock.calls[2][1]?.body).toBe(JSON.stringify({ login: user.login, password }));
  fireEvent.change(input, { target: { value: 'я'.repeat(36) } });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('регистрирует пользователя без @ и передаёт поле login', async () => {
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(guest())
    .mockImplementationOnce(async () => csrf('one'))
    .mockResolvedValueOnce(new Response(null, { status: 201 }));
  renderAt('/register');
  const login = await screen.findByLabelText('Логин');
  fireEvent.change(login, { target: { value: ' Участник-51 ' } });
  fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: credentials.password } });
  fireEvent.click(screen.getByRole('button', { name: 'Зарегистрироваться' }));
  expect(await screen.findByRole('heading', { name: 'Аккаунт создан' })).toBeVisible();
  expect(request.mock.calls[2][1]?.body).toBe(
    JSON.stringify({ login: 'Участник-51', password: credentials.password }),
  );
});
