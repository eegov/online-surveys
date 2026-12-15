import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { SurveyPublicationSection } from './SurveyPublicationSection';

const baseUrl = '/api/surveys/42';
const csrfUrl = '/api/auth/csrf';
const pubId = 'AbCdEfGh1234567890_-ab';
const draft = { surveyId: 42, status: 'DRAFT', publicId: null, publicPath: null };
const published = { surveyId: 42, status: 'PUBLISHED', publicId: pubId, publicPath: `/s/${pubId}` };
const closed = { surveyId: 42, status: 'CLOSED', publicId: pubId, publicPath: `/s/${pubId}` };

function csrfResponse(token = 'tok%2B1') {
  document.cookie = `XSRF-TOKEN=${token}; path=/`;
  return new Response(null, { status: 204 });
}

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status });
}

afterEach(() => {
  vi.restoreAllMocks();
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});

describe('SurveyPublicationSection: публикация, ссылка, закрытие и повторное открытие', () => {
  it('проводит полный цикл статусов с сохранением ссылки и копированием на текущем origin', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(draft))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse(published))
      .mockImplementationOnce(async () => csrfResponse('tok2'))
      .mockResolvedValueOnce(jsonResponse(closed))
      .mockImplementationOnce(async () => csrfResponse('tok3'))
      .mockResolvedValueOnce(jsonResponse(published));

    render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
    expect(await screen.findByText('Черновик')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать опрос' }));
    const expectedUrl = `${window.location.origin}/s/${pubId}`;
    expect(await screen.findByDisplayValue(expectedUrl)).toBeVisible();
    expect(screen.getByText('Опубликован')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Копировать ссылку' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expectedUrl));
    expect(await screen.findByText('Ссылка скопирована.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть приём ответов' }));
    expect(await screen.findByText('Закрыт')).toBeVisible();
    expect(screen.getByDisplayValue(expectedUrl)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Открыть приём снова' }));
    expect(await screen.findByText('Опубликован')).toBeVisible();
    expect(screen.getByDisplayValue(expectedUrl)).toBeVisible();

    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)).toEqual([
      `GET ${baseUrl}/publication`,
      `GET ${csrfUrl}`,
      `POST ${baseUrl}/publish`,
      `GET ${csrfUrl}`,
      `POST ${baseUrl}/close`,
      `GET ${csrfUrl}`,
      `POST ${baseUrl}/reopen`,
    ]);
    expect(fetchMock.mock.calls[2][1]?.headers).toEqual({ 'X-XSRF-TOKEN': 'tok+1' });
  });

  it('показывает подсказку при недоступном буфере обмена', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(published));

    render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue(`${window.location.origin}/s/${pubId}`);
    fireEvent.click(screen.getByRole('button', { name: 'Копировать ссылку' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Скопируйте ссылку из поля вручную');
  });
});

describe('SurveyPublicationSection: потеря ответа, 409 и сверка состояния', () => {
  it('сверяет состояние после потери ответа сети и показывает применившуюся публикацию', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(draft))
      .mockImplementationOnce(async () => csrfResponse())
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(published));

    render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Опубликовать опрос' });

    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать опрос' }));
    expect(await screen.findByText('Опубликован')).toBeVisible();
    expect(screen.getByDisplayValue(`${window.location.origin}/s/${pubId}`)).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Ответ сервера был потерян');
  });

  it('сверяет состояние при 409 и после 500 без применения изменения', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(published))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(
        jsonResponse({ code: 'INVALID_SURVEY_STATE', message: 'Приём ответов уже закрыт' }, 409),
      )
      .mockResolvedValueOnce(jsonResponse(closed))
      .mockImplementationOnce(async () => csrfResponse('tok2'))
      .mockResolvedValueOnce(new Response('internal-error', { status: 500 }))
      .mockResolvedValueOnce(jsonResponse(closed));

    render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Закрыть приём ответов' });

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть приём ответов' }));
    expect(await screen.findByText('Закрыт')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Приём ответов уже закрыт');

    fireEvent.click(screen.getByRole('button', { name: 'Открыть приём снова' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Ответ сервера потерян');
    expect(alert.textContent).not.toContain('internal-error');
    expect(screen.getByText('Закрыт')).toBeVisible();
  });
});

describe('SurveyPublicationSection: повторный клик, отмена, права и маршрут', () => {
  it('игнорирует повторный клик во время запроса и отменяет запрос при смене surveyId', async () => {
    let finishPost!: (value: Response) => void;
    const pendingPost = new Promise<Response>((resolve) => {
      finishPost = resolve;
    });
    let capturedSignal: AbortSignal | undefined;

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(draft))
      .mockImplementationOnce(async () => csrfResponse())
      .mockImplementationOnce((_url, init) => {
        capturedSignal = init?.signal ?? undefined;
        return pendingPost;
      })
      .mockResolvedValueOnce(jsonResponse({ ...closed, surveyId: 77 }));

    const { rerender } = render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
    const button = await screen.findByRole('button', { name: 'Опубликовать опрос' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    rerender(<SurveyPublicationSection surveyId="77" onExpired={vi.fn()} />);
    expect(capturedSignal?.aborted).toBe(true);
    finishPost(new Response(null, { status: 500 }));
    expect(await screen.findByText('Закрыт')).toBeVisible();
  });

  it('обрабатывает 401, 403 CSRF, 404 и повторную загрузку', async () => {
    const onExpired = vi.fn();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ code: 'SURVEY_NOT_FOUND', message: 'Опрос не найден' }, 404),
      )
      .mockResolvedValueOnce(jsonResponse(draft))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'CSRF_INVALID',
            message: 'Сессия устарела. Обновите страницу и повторите действие',
          },
          403,
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 401 }));

    render(<SurveyPublicationSection surveyId="42" onExpired={onExpired} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Опрос не найден');

    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await screen.findByRole('button', { name: 'Опубликовать опрос' });
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать опрос' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Сессия устарела');

    fireEvent.click(screen.getByRole('button', { name: 'Обновить состояние' }));
    await waitFor(() => expect(onExpired).toHaveBeenCalledTimes(1));
  });

  it('маршрут /surveys/:id/publication открывает опубликованный опрос напрямую и редиректит гостя', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 1, email: 'a@example.test' }))
      .mockResolvedValueOnce(jsonResponse(published));

    const { unmount } = render(
      <MemoryRouter initialEntries={['/surveys/42/publication']}>
        <App />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('heading', { name: 'Управление публикацией опроса' }),
    ).toBeVisible();
    expect(await screen.findByDisplayValue(`${window.location.origin}/s/${pubId}`)).toBeVisible();
    unmount();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 401 }));
    render(
      <MemoryRouter initialEntries={['/surveys/42/publication']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
  });
});

describe('регрессии reviewer-d15-005: обрыв тела 200, сбой GET и CSRF (дефект 2)', () => {
  it.each([
    ['publish', draft, 'Опубликовать опрос', published, 'Опубликован'],
    ['close', published, 'Закрыть приём ответов', closed, 'Закрыт'],
    ['reopen', closed, 'Открыть приём снова', published, 'Опубликован'],
  ] as const)(
    'при обрыве тела 200 для %s сверяет статус через GET без повтора POST',
    async (action, initial, buttonLabel, after, expectedLabel) => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse(initial))
        .mockImplementationOnce(async () => csrfResponse())
        .mockResolvedValueOnce(
          new Response('{"surveyId":42,"status":', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(jsonResponse(after));

      render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: buttonLabel }));

      expect(await screen.findByText(expectedLabel)).toBeVisible();
      expect(screen.getByDisplayValue(`${window.location.origin}/s/${pubId}`)).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent('Ответ сервера был потерян');
      const postCalls = fetchMock.mock.calls.filter(
        ([url, init]) => url === `${baseUrl}/${action}` && init?.method === 'POST',
      );
      expect(postCalls).toHaveLength(1);
    },
  );

  it('при сбое контрольного GET после обрыва тела 200 сообщает ошибку без повтора POST', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(published))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(new Response('{', { status: 200 }))
      .mockResolvedValueOnce(new Response('db-down', { status: 500 }));

    render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Закрыть приём ответов' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'не удалось проверить актуальное состояние',
    );
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('отличает сбой GET /csrf до POST от потери ответа на переход', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(draft))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));

    render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Опубликовать опрос' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подготовить запрос');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('регрессии reviewer-d15-005: потеря доступа и смена пользователя (дефект 3)', () => {
  it('при 404 после ранее загруженной ссылки убирает старую ссылку, копирование и перепроверяет сессию', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ id: 1, email: 'author-a@example.test' }))
      .mockResolvedValueOnce(jsonResponse(published))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(
        jsonResponse({ code: 'SURVEY_NOT_FOUND', message: 'Опрос не найден' }, 404),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 2, email: 'author-b@example.test' }))
      .mockResolvedValueOnce(
        jsonResponse({ code: 'SURVEY_NOT_FOUND', message: 'Опрос не найден' }, 404),
      );

    render(
      <MemoryRouter initialEntries={['/surveys/42/publication']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByDisplayValue(`${window.location.origin}/s/${pubId}`)).toBeVisible();
    expect(screen.getByText('author-a@example.test')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть приём ответов' }));

    await waitFor(() => expect(screen.getByText('author-b@example.test')).toBeVisible());
    expect(
      screen.queryByDisplayValue(`${window.location.origin}/s/${pubId}`),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Копировать ссылку' })).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Опрос не найден');
    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/auth/me')).toHaveLength(2);
  });

  it('при смене пользователя во время незавершённого POST отменяет запрос и не показывает чужую ссылку', async () => {
    let finishPost!: (value: Response) => void;
    const pendingPost = new Promise<Response>((resolve) => {
      finishPost = resolve;
    });
    let postSignal: AbortSignal | undefined;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/auth/me') return jsonResponse({ id: 1, email: 'a@example.test' });
      if (url === csrfUrl) return csrfResponse();
      if (url === `${baseUrl}/publication`) return jsonResponse(draft);
      if (url === `${baseUrl}/publish`) {
        postSignal = init?.signal ?? undefined;
        return pendingPost;
      }
      if (url === '/api/auth/logout') return new Response(null, { status: 204 });
      return new Response(null, { status: 404 });
    });

    render(
      <MemoryRouter initialEntries={['/surveys/42/publication']}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Опубликовать опрос' }));
    await waitFor(() => expect(postSignal).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
    expect(postSignal?.aborted).toBe(true);

    finishPost(jsonResponse(published));
    expect(
      screen.queryByDisplayValue(`${window.location.origin}/s/${pubId}`),
    ).not.toBeInTheDocument();
  });
});

describe('регрессии reviewer-d15-005: границы валидации ответа и блокировка публикации', () => {
  it.each([
    { ...published, surveyId: 99 },
    { ...published, publicPath: '/s/other-token' },
    { ...published, surveyId: Number.MAX_SAFE_INTEGER + 1 },
  ])('отклоняет некорректный ответ GET публикации #%#', async (badPayload) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(badPayload));
    render(<SurveyPublicationSection surveyId="42" onExpired={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Некорректный ответ сервера');
  });

  it('при неожиданном статусе в 200 после POST сверяет состояние через GET и блокирует публикацию при причине', async () => {
    const onPublicationChange = vi.fn();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(draft))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse(draft))
      .mockResolvedValueOnce(jsonResponse(published));

    const { rerender } = render(
      <SurveyPublicationSection
        surveyId="42"
        onExpired={vi.fn()}
        publishBlockedReason="Сначала сохраните изменения опроса."
        onPublicationChange={onPublicationChange}
      />,
    );
    const btn = await screen.findByRole('button', { name: 'Опубликовать опрос' });
    expect(btn).toBeDisabled();
    expect(screen.getByText('Сначала сохраните изменения опроса.')).toBeVisible();

    rerender(
      <SurveyPublicationSection
        surveyId="42"
        onExpired={vi.fn()}
        onPublicationChange={onPublicationChange}
      />,
    );
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(await screen.findByText('Опубликован')).toBeVisible();
    await waitFor(() => expect(onPublicationChange).toHaveBeenLastCalledWith(published));
  });
});

const accessDenied = () =>
  jsonResponse({ code: 'SURVEY_NOT_FOUND', message: 'Опрос не найден' }, 404);

describe('регрессии reviewer-d15-007: неподтверждённый переход (дефект 3)', () => {
  it.each([
    ['publish', draft, 'Опубликовать опрос', published, 'Опубликован', false],
    ['close', published, 'Закрыть приём ответов', closed, 'Закрыт', true],
  ] as const)(
    'после обрыва тела 200 для %s и сбоя контрольного GET блокирует повтор до подтверждённого статуса',
    async (action, initial, label, after, afterLabel, startsPublished) => {
      const onGuardChange = vi.fn();
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse(initial))
        .mockImplementationOnce(async () => csrfResponse())
        .mockResolvedValueOnce(new Response('{', { status: 200 }))
        .mockResolvedValueOnce(new Response('db-down', { status: 500 }))
        .mockResolvedValueOnce(jsonResponse(after));
      const posts = () =>
        fetchMock.mock.calls.filter(
          ([u, i]) => u === `${baseUrl}/${action}` && i?.method === 'POST',
        );

      render(
        <SurveyPublicationSection
          surveyId="42"
          onExpired={vi.fn()}
          onGuardChange={onGuardChange}
        />,
      );
      fireEvent.click(await screen.findByRole('button', { name: label }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'не удалось проверить актуальное состояние',
      );
      const primary = screen.getByRole('button', { name: label });
      expect(primary).toBeDisabled();
      fireEvent.click(primary);
      expect(screen.getByRole('button', { name: 'Обновить состояние' })).toBeEnabled();
      expect(onGuardChange).toHaveBeenLastCalledWith({
        published: startsPublished,
        unconfirmed: true,
      });
      expect(posts()).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: 'Обновить состояние' }));
      expect(await screen.findByText(afterLabel)).toBeVisible();
      await waitFor(() =>
        expect(onGuardChange).toHaveBeenLastCalledWith({ published: true, unconfirmed: false }),
      );
      expect(posts()).toHaveLength(1);
    },
  );
});

describe('регрессии reviewer-d15-007: запрет записи не снимается при обновлении статуса (дефект 2)', () => {
  it.each([
    ['медленный GET', () => new Promise<Response>(() => {})],
    ['ответ 500', async () => new Response('db-down', { status: 500 })],
  ] as const)('сохраняет признак публикации при обновлении: %s', async (_name, reply) => {
    const onGuardChange = vi.fn();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(published))
      .mockImplementationOnce(reply);

    render(
      <SurveyPublicationSection surveyId="42" onExpired={vi.fn()} onGuardChange={onGuardChange} />,
    );
    await screen.findByText('Опубликован');
    await waitFor(() =>
      expect(onGuardChange).toHaveBeenLastCalledWith({ published: true, unconfirmed: false }),
    );
    const before = onGuardChange.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'Обновить состояние' }));
    await waitFor(() => expect(screen.queryByText('Опубликован')).not.toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 20));
    const during = onGuardChange.mock.calls.slice(before).map(([guard]) => guard.published);
    expect(during.every(Boolean)).toBe(true);
    expect(onGuardChange).toHaveBeenLastCalledWith({ published: true, unconfirmed: false });
  });

  it.each([
    ['при первичной загрузке', 0],
    ['при обновлении', 1],
  ] as const)('сообщает о потере доступа при 404 %s', async (_name, refreshes) => {
    const onAccessLost = vi.fn();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(refreshes ? jsonResponse(published) : accessDenied());
    if (refreshes) fetchMock.mockResolvedValueOnce(accessDenied());

    render(
      <SurveyPublicationSection surveyId="42" onExpired={vi.fn()} onAccessLost={onAccessLost} />,
    );
    if (refreshes) {
      fireEvent.click(await screen.findByRole('button', { name: 'Обновить состояние' }));
    }
    expect(await screen.findByRole('alert')).toHaveTextContent('Опрос не найден');
    expect(onAccessLost).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Копировать ссылку' })).not.toBeInTheDocument();
  });
});

function routeFetch(routes: Record<string, () => Response | Promise<Response>>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const handler = routes[`${init?.method ?? 'GET'} ${String(input)}`];
    return handler ? handler() : new Response(null, { status: 404 });
  });
}

describe('регрессии reviewer-d15-007: смена пользователя в другой вкладке', () => {
  it('при возврате фокуса перепроверяет /me и убирает ссылку прежнего пользователя', async () => {
    let currentUser = { id: 1, email: 'author-a@example.test' };
    routeFetch({
      'GET /api/auth/me': () => jsonResponse(currentUser),
      [`GET ${baseUrl}/publication`]: () =>
        currentUser.id === 1 ? jsonResponse(published) : accessDenied(),
    });
    render(
      <MemoryRouter initialEntries={['/surveys/42/publication']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByDisplayValue(`${window.location.origin}/s/${pubId}`)).toBeVisible();

    currentUser = { id: 2, email: 'author-b@example.test' };
    fireEvent.focus(window);

    expect(await screen.findByText('author-b@example.test')).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByDisplayValue(`${window.location.origin}/s/${pubId}`),
      ).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Опрос не найден');
  });

  it('поздний 200 прежнего пользователя после смены сессии не показывает ссылку', async () => {
    let currentUser = { id: 1, email: 'author-a@example.test' };
    let finishPost!: (value: Response) => void;
    routeFetch({
      'GET /api/auth/me': () => jsonResponse(currentUser),
      [`GET ${baseUrl}/publication`]: () =>
        currentUser.id === 1 ? jsonResponse(draft) : accessDenied(),
      [`GET ${csrfUrl}`]: () => csrfResponse(),
      [`POST ${baseUrl}/publish`]: () =>
        new Promise<Response>((resolve) => {
          finishPost = resolve;
        }),
    });
    render(
      <MemoryRouter initialEntries={['/surveys/42/publication']}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Опубликовать опрос' }));
    await waitFor(() => expect(finishPost).toBeDefined());

    currentUser = { id: 2, email: 'author-b@example.test' };
    fireEvent.focus(window);
    expect(await screen.findByText('author-b@example.test')).toBeVisible();
    finishPost(jsonResponse(published));

    expect(await screen.findByRole('alert')).toHaveTextContent('Опрос не найден');
    expect(
      screen.queryByDisplayValue(`${window.location.origin}/s/${pubId}`),
    ).not.toBeInTheDocument();
  });
});

const link = `${window.location.origin}/s/${pubId}`;
const authorA = { id: 1, email: 'author-a@example.test' };
const authorB = { id: 2, email: 'author-b@example.test' };

function renderApp() {
  render(
    <MemoryRouter initialEntries={['/surveys/42/publication']}>
      <App />
    </MemoryRouter>,
  );
}

function expectPreviousSessionHidden() {
  expect(screen.getByDisplayValue(link)).not.toBeVisible();
  expect(screen.queryByText(authorA.email)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Копировать ссылку' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Закрыть приём ответов' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Мои опросы' })).not.toBeInTheDocument();
}

describe('регрессии astra-d15-016: сбой фоновой перепроверки /me', () => {
  it.each([
    ['ответ 500', () => jsonResponse({ code: 'INTERNAL_ERROR', message: 'Сбой' }, 500)],
    ['обрыв сети', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)(
    'при сбое /me (%s) скрывает прежнюю сессию и после повтора возвращает её без перезагрузки',
    async (_name, failure) => {
      let me: () => Response | Promise<Response> = () => jsonResponse(authorA);
      const fetchMock = routeFetch({
        'GET /api/auth/me': () => me(),
        [`GET ${baseUrl}/publication`]: () => jsonResponse(published),
      });
      const publicationLoads = () =>
        fetchMock.mock.calls.filter(([url]) => url === `${baseUrl}/publication`).length;
      renderApp();
      expect(await screen.findByDisplayValue(link)).toBeVisible();
      expect(screen.getByText(authorA.email)).toBeVisible();
      const loads = publicationLoads();

      me = failure;
      fireEvent.focus(window);

      expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить сессию');
      expectPreviousSessionHidden();

      me = () => jsonResponse(authorA);
      fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));

      await waitFor(() => expect(screen.getByDisplayValue(link)).toBeVisible());
      expect(screen.getByText(authorA.email)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Закрыть приём ответов' })).toBeVisible();
      expect(publicationLoads()).toBe(loads);
    },
  );
});

describe('регрессии astra-d15-016: скрытие до ответа /me', () => {
  it('скрывает прежнюю сессию до ответа /me после возврата фокуса', async () => {
    let me: () => Response | Promise<Response> = () => jsonResponse(authorA);
    routeFetch({
      'GET /api/auth/me': () => me(),
      [`GET ${baseUrl}/publication`]: () => jsonResponse(published),
    });
    renderApp();
    expect(await screen.findByDisplayValue(link)).toBeVisible();

    let answer!: (value: Response) => void;
    me = () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      });
    fireEvent.focus(window);
    await waitFor(() => expect(answer).toBeDefined());
    expect(screen.getByRole('status')).toHaveTextContent('Проверяем сессию');
    expectPreviousSessionHidden();

    answer(jsonResponse(authorA));
    await waitFor(() => expect(screen.getByDisplayValue(link)).toBeVisible());
    expect(screen.getByText(authorA.email)).toBeVisible();
  });

  it('скрывает прежнюю сессию сразу при уходе со вкладки', async () => {
    routeFetch({
      'GET /api/auth/me': () => jsonResponse(authorA),
      [`GET ${baseUrl}/publication`]: () => jsonResponse(published),
    });
    renderApp();
    expect(await screen.findByDisplayValue(link)).toBeVisible();

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    expectPreviousSessionHidden();

    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(screen.getByDisplayValue(link)).toBeVisible());
  });
});

describe('регрессии samir-d15-011: повторный уход со вкладки при медленном /me', () => {
  it('отбрасывает поздний 200 прежнего /me до возврата на вкладку', async () => {
    let me: () => Response | Promise<Response> = () => jsonResponse(authorA);
    routeFetch({
      'GET /api/auth/me': () => me(),
      [`GET ${baseUrl}/publication`]: () => jsonResponse(published),
    });
    renderApp();
    expect(await screen.findByDisplayValue(link)).toBeVisible();

    let lateAnswer!: (value: Response) => void;
    me = () =>
      new Promise<Response>((resolve) => {
        lateAnswer = resolve;
      });
    fireEvent.focus(window);
    await waitFor(() => expect(lateAnswer).toBeDefined());

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    lateAnswer(jsonResponse(authorA));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectPreviousSessionHidden();

    me = () => jsonResponse(authorA);
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(screen.getByDisplayValue(link)).toBeVisible());
    expect(screen.getByText(authorA.email)).toBeVisible();
  });

  it('поздний 200 прежнего пользователя при сбое /me не показывает ссылку и действия', async () => {
    let currentUser = authorA;
    let meFails = false;
    let finishPost!: (value: Response) => void;
    routeFetch({
      'GET /api/auth/me': () =>
        meFails ? Promise.reject(new TypeError('Failed to fetch')) : jsonResponse(currentUser),
      [`GET ${baseUrl}/publication`]: () =>
        currentUser.id === authorA.id ? jsonResponse(draft) : accessDenied(),
      [`GET ${csrfUrl}`]: () => csrfResponse(),
      [`POST ${baseUrl}/publish`]: () =>
        new Promise<Response>((resolve) => {
          finishPost = resolve;
        }),
    });
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Опубликовать опрос' }));
    await waitFor(() => expect(finishPost).toBeDefined());

    currentUser = authorB;
    meFails = true;
    fireEvent.focus(window);
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось проверить сессию');
    finishPost(jsonResponse(published));

    expect(await screen.findByDisplayValue(link)).not.toBeVisible();
    expectPreviousSessionHidden();

    meFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    expect(await screen.findByText(authorB.email)).toBeVisible();
    expect(await screen.findByRole('alert')).toHaveTextContent('Опрос не найден');
    expect(screen.queryByDisplayValue(link)).not.toBeInTheDocument();
  });
});

describe('стык с #24: одна проверка сессии на возврат', () => {
  it('в списке опросов focus вызывает один /me и оставляет автора подтверждённым', async () => {
    const fetchMock = routeFetch({
      'GET /api/auth/me': () => jsonResponse(authorA),
      'GET /api/surveys': () => jsonResponse([]),
      [`GET ${baseUrl}/publication`]: () => jsonResponse(published),
    });
    const meCalls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/auth/me').length;
    render(
      <MemoryRouter initialEntries={['/surveys']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByText(authorA.email)).toBeVisible();
    expect(await screen.findByText(/У вас пока нет опросов/)).toBeVisible();
    const before = meCalls();

    fireEvent.focus(window);
    expect(await screen.findByText(authorA.email)).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(meCalls()).toBe(before + 1);
    expect(screen.getByRole('link', { name: 'Мои опросы' })).toBeVisible();
  });

  it('после перехода от публикации к списку focus тоже вызывает один /me', async () => {
    const fetchMock = routeFetch({
      'GET /api/auth/me': () => jsonResponse(authorA),
      'GET /api/surveys': () => jsonResponse([]),
      [`GET ${baseUrl}/publication`]: () => jsonResponse(published),
    });
    const meCalls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/auth/me');
    renderApp();
    expect(await screen.findByDisplayValue(link)).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'К списку опросов' }));
    expect(await screen.findByRole('heading', { name: 'Мои опросы' })).toBeVisible();
    const before = meCalls().length;

    fireEvent.focus(window);
    expect(await screen.findByText(authorA.email)).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(meCalls()).toHaveLength(before + 1);
  });
});
