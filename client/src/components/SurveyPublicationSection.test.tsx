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
