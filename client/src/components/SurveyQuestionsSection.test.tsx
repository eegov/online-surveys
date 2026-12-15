import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SurveyQuestionsSection } from './SurveyQuestionsSection';

const surveyUrl = '/api/surveys/42/questions';
const csrfUrl = '/api/auth/csrf';

const initialQ10 = {
  id: 10,
  type: 'SINGLE_CHOICE',
  text: 'Первый вопрос',
  options: [
    { id: 100, text: 'Да' },
    { id: 101, text: 'Нет' },
  ],
};

const initialQ11 = {
  id: 11,
  type: 'MULTIPLE_CHOICE',
  text: 'Удаляемый вопрос',
  options: [{ id: 102, text: 'Один' }],
};

const crudSequence = (() => {
  const patched = { ...initialQ10, type: 'MULTIPLE_CHOICE', text: 'Изменённый вопрос' };
  const addedOpt = { ...patched, options: [...patched.options, { id: 103, text: 'Иногда' }] };
  const renamedOpt = {
    ...patched,
    options: [
      { id: 100, text: 'Точно да' },
      { id: 101, text: 'Нет' },
      { id: 103, text: 'Иногда' },
    ],
  };
  const deletedOpt = { ...patched, options: [renamedOpt.options[0], renamedOpt.options[2]] };
  const orderedOpt = { ...patched, options: [renamedOpt.options[2], renamedOpt.options[0]] };
  const createdQ12 = {
    id: 12,
    type: 'SINGLE_CHOICE',
    text: 'Новый вопрос',
    options: [
      { id: 200, text: 'А' },
      { id: 201, text: 'Б' },
    ],
  };
  return { patched, addedOpt, renamedOpt, deletedOpt, orderedOpt, createdQ12 };
})();

function csrfResponse(token = 'csrf%2B42') {
  document.cookie = `XSRF-TOKEN=${token}; path=/`;
  return new Response(null, { status: 204 });
}

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function questionGroup(index: number) {
  return within(screen.getByRole('group', { name: `Вопрос ${index}` }));
}

function addAndFillQuestion(index: number, text: string, first: string, second: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Добавить вопрос' }));
  fireEvent.change(questionGroup(index).getByRole('textbox', { name: 'Текст вопроса' }), {
    target: { value: text },
  });
  fireEvent.change(questionGroup(index).getByRole('textbox', { name: 'Вариант 1' }), {
    target: { value: first },
  });
  fireEvent.change(questionGroup(index).getByRole('textbox', { name: 'Вариант 2' }), {
    target: { value: second },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});

describe('SurveyQuestionsSection: загрузка и CRUD', () => {
  it('сохраняет изменения, варианты, перестановки и удаление с CSRF и не шлёт пустой повтор', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([initialQ10, initialQ11]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse(crudSequence.patched))
      .mockResolvedValueOnce(jsonResponse(crudSequence.addedOpt, 201))
      .mockResolvedValueOnce(jsonResponse(crudSequence.renamedOpt))
      .mockResolvedValueOnce(jsonResponse(crudSequence.deletedOpt))
      .mockResolvedValueOnce(jsonResponse(crudSequence.orderedOpt))
      .mockResolvedValueOnce(jsonResponse(crudSequence.createdQ12, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse([crudSequence.createdQ12, crudSequence.orderedOpt]));

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    expect(await screen.findByDisplayValue('Первый вопрос')).toBeVisible();

    fireEvent.change(questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' }), {
      target: { value: 'Изменённый вопрос' },
    });
    fireEvent.change(questionGroup(1).getByRole('combobox', { name: 'Тип ответа' }), {
      target: { value: 'MULTIPLE_CHOICE' },
    });
    fireEvent.change(questionGroup(1).getByRole('textbox', { name: 'Вариант 1' }), {
      target: { value: 'Точно да' },
    });
    fireEvent.click(questionGroup(1).getByRole('button', { name: 'Добавить вариант' }));
    fireEvent.change(questionGroup(1).getByRole('textbox', { name: 'Вариант 3' }), {
      target: { value: 'Иногда' },
    });
    fireEvent.click(questionGroup(1).getByRole('button', { name: 'Удалить вариант 2' }));
    fireEvent.click(questionGroup(1).getByRole('button', { name: 'Переместить вариант 2 вверх' }));
    fireEvent.click(questionGroup(2).getByRole('button', { name: 'Удалить вопрос 2' }));
    addAndFillQuestion(2, 'Новый вопрос', 'А', 'Б');
    fireEvent.click(questionGroup(2).getByRole('button', { name: 'Переместить вопрос 2 вверх' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)).toEqual([
      `GET ${surveyUrl}`,
      `GET ${csrfUrl}`,
      `PATCH ${surveyUrl}/10`,
      `POST ${surveyUrl}/10/options`,
      `PATCH ${surveyUrl}/10/options/100`,
      `DELETE ${surveyUrl}/10/options/101`,
      `PUT ${surveyUrl}/10/options/order`,
      `POST ${surveyUrl}`,
      `DELETE ${surveyUrl}/11`,
      `PUT ${surveyUrl}/order`,
    ]);
    expect(fetchMock.mock.calls[7][1]?.headers).toEqual({
      'X-XSRF-TOKEN': 'csrf+42',
      'Content-Type': 'application/json',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
    expect(await screen.findByText('Изменений нет.')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });
});

describe('SurveyQuestionsSection: частичный отказ', () => {
  it('при отказе в середине сохранения сохраняет ввод и при повторе не дублирует созданный вопрос', async () => {
    const first = {
      id: 50,
      type: 'SINGLE_CHOICE',
      text: 'Первый новый',
      options: [
        { id: 500, text: 'А' },
        { id: 501, text: 'Б' },
      ],
    };
    const second = {
      id: 51,
      type: 'SINGLE_CHOICE',
      text: 'Второй новый',
      options: [
        { id: 510, text: 'В' },
        { id: 511, text: 'Г' },
      ],
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse(first, 201))
      .mockResolvedValueOnce(new Response('internal-db-host', { status: 500 }))
      .mockImplementationOnce(async () => csrfResponse('csrf2'))
      .mockResolvedValueOnce(jsonResponse(second, 201));

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    addAndFillQuestion(1, 'Первый новый', 'А', 'Б');
    addAndFillQuestion(2, 'Второй новый', 'В', 'Г');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Уже сохранённые шаги учтены');
    expect(alert.textContent).not.toContain('internal-db-host');
    expect(screen.getByDisplayValue('Первый новый')).toBeVisible();
    expect(screen.getByDisplayValue('Второй новый')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();

    const postTexts = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => (JSON.parse(String(init?.body)) as { text: string }).text);
    expect(postTexts).toEqual(['Первый новый', 'Второй новый', 'Второй новый']);
  });
});

describe('SurveyQuestionsSection: двойная отправка и отмена', () => {
  it('блокирует двойную отправку и отменяет запросы при смене surveyId', async () => {
    let finishPost!: (value: Response) => void;
    const pendingPost = new Promise<Response>((resolve) => {
      finishPost = resolve;
    });
    let capturedSignal: AbortSignal | undefined;

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockImplementationOnce((_url, init) => {
        capturedSignal = init?.signal ?? undefined;
        return pendingPost;
      })
      .mockResolvedValueOnce(
        jsonResponse([
          {
            id: 99,
            type: 'SINGLE_CHOICE',
            text: 'Другой опрос',
            options: [{ id: 990, text: 'Ок' }],
          },
        ]),
      );

    const { rerender } = render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    addAndFillQuestion(1, 'Долгий', 'Да', 'Нет');

    const form = screen.getByRole('button', { name: 'Сохранить вопросы' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(screen.getByRole('button', { name: 'Сохраняем вопросы…' })).toBeDisabled();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    rerender(<SurveyQuestionsSection surveyId="77" onExpired={vi.fn()} />);
    expect(capturedSignal?.aborted).toBe(true);
    finishPost(new Response(null, { status: 500 }));
    expect(await screen.findByDisplayValue('Другой опрос')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('SurveyQuestionsSection: сессия, ошибки и валидация', () => {
  it('обрабатывает 401 на загрузке и сохранении и повторяет загрузку после ошибки', async () => {
    const onExpiredLoad = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 401 }));
    const { unmount } = render(<SurveyQuestionsSection surveyId="42" onExpired={onExpiredLoad} />);
    await waitFor(() => expect(onExpiredLoad).toHaveBeenCalledTimes(1));
    unmount();

    const onExpiredSave = vi.fn();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ code: 'NOT_FOUND', message: 'Ресурс не найден' }, 404))
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));

    render(<SurveyQuestionsSection surveyId="42" onExpired={onExpiredSave} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ресурс не найден');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    addAndFillQuestion(1, 'Вопрос', 'Да', 'Нет');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
    await waitFor(() => expect(onExpiredSave).toHaveBeenCalledTimes(1));
  });

  it('показывает ошибку CSRF или 409 и сохраняет пользовательский ввод', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'SURVEY_NOT_DRAFT',
            message: 'Изменять вопросы и варианты можно только у черновика',
          },
          409,
        ),
      );

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    addAndFillQuestion(1, 'Сохранённый ввод', 'Да', 'Нет');

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Разрешите cookie');
    expect(screen.getByDisplayValue('Сохранённый ввод')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Изменять вопросы и варианты можно только у черновика',
    );
    expect(screen.getByDisplayValue('Сохранённый ввод')).toBeVisible();
  });

  it('сохраняет встроенную валидацию QuestionEditor и не отправляет пустой вопрос', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse([]));

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить вопрос' }));

    const form = screen.getByRole('button', { name: 'Сохранить вопросы' }).closest('form')!;
    expect(form.checkValidity()).toBe(false);
    fireEvent.invalid(questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' }));
    expect(
      questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' }),
    ).toHaveAccessibleDescription('Введите текст вопроса.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
