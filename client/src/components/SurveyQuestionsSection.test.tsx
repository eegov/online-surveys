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

it('меняет выбор с Другим на TEXT и сверяет результат после потери подтверждения', async () => {
  const choice = { ...initialQ10, allowOther: true };
  const text = { ...choice, type: 'TEXT', options: [], allowOther: false };
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(jsonResponse([choice]))
    .mockImplementationOnce(async () => csrfResponse())
    .mockResolvedValueOnce(jsonResponse([choice]))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(jsonResponse([text]));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
  expect(await screen.findByRole('checkbox', { name: /Другое/ })).toBeChecked();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'TEXT' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
  expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
  expect(screen.queryByRole('checkbox', { name: /Другое/ })).not.toBeInTheDocument();
  expect(screen.getByRole('combobox')).toHaveValue('TEXT');
  expect(request).toHaveBeenCalledTimes(5);
  expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({
    type: 'TEXT',
    text: choice.text,
    options: [],
    allowOther: false,
    required: false,
  });
});

function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
}

describe('SurveyQuestionsSection: обязательность вопроса', () => {
  const name = 'Обязательный вопрос';

  it('сохраняет флаг через PATCH, видит его после перечитывания и снимает его', async () => {
    const strict = { ...initialQ10, required: true };
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([initialQ10]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse([initialQ10]))
      .mockResolvedValueOnce(jsonResponse(strict))
      .mockResolvedValueOnce(jsonResponse([strict]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse([strict]))
      .mockResolvedValueOnce(jsonResponse(initialQ10));
    const view = render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    const toggle = await screen.findByRole('checkbox', { name });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    save();
    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
    expect(request.mock.calls[3][0]).toBe(`${surveyUrl}/10`);
    expect(request.mock.calls[3][1]?.method).toBe('PATCH');
    expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({
      type: 'SINGLE_CHOICE',
      text: initialQ10.text,
      required: true,
    });
    view.unmount();

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    const reloaded = await screen.findByRole('checkbox', { name });
    expect(reloaded).toBeChecked();
    fireEvent.click(reloaded);
    save();
    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
    expect(JSON.parse(String(request.mock.calls[7][1]?.body))).toEqual({
      type: 'SINGLE_CHOICE',
      text: initialQ10.text,
      required: false,
    });
    expect(request).toHaveBeenCalledTimes(8);
  });
});

describe('SurveyQuestionsSection: обязательность при создании и конфликте', () => {
  const name = 'Обязательный вопрос';

  it('создаёт обязательный вопрос и отвергает ответ сервера без флага', async () => {
    const created = {
      id: 12,
      type: 'SINGLE_CHOICE',
      text: 'Новый вопрос',
      required: true,
      options: [
        { id: 200, text: 'А' },
        { id: 201, text: 'Б' },
      ],
    };
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse({ ...created, required: false }, 201));
    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Добавить вопрос' })).toBeEnabled();
    addAndFillQuestion(1, 'Новый вопрос', 'А', 'Б');
    fireEvent.click(questionGroup(1).getByRole('checkbox', { name }));
    save();
    expect(await screen.findByText('Некорректный ответ сервера.')).toBeVisible();
    expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({
      type: 'SINGLE_CHOICE',
      text: 'Новый вопрос',
      required: true,
      options: ['А', 'Б'],
    });
    expect(questionGroup(1).getByRole('checkbox', { name })).toBeChecked();
  });

  it('считает конфликтом ответ PATCH, в котором флаг не изменился', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([initialQ10]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse([initialQ10]))
      .mockResolvedValueOnce(jsonResponse(initialQ10));
    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole('checkbox', { name }));
    save();
    expect(await screen.findByText(/Вопросы уже изменены в другой вкладке/)).toBeVisible();
    expect(screen.getByRole('checkbox', { name })).toBeChecked();
  });
});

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
      .mockResolvedValueOnce(jsonResponse([initialQ10, initialQ11]))
      .mockResolvedValueOnce(jsonResponse(crudSequence.patched))
      .mockResolvedValueOnce(jsonResponse(crudSequence.addedOpt, 201))
      .mockResolvedValueOnce(jsonResponse(crudSequence.renamedOpt))
      .mockResolvedValueOnce(jsonResponse(crudSequence.deletedOpt))
      .mockResolvedValueOnce(jsonResponse(crudSequence.orderedOpt))
      .mockResolvedValueOnce(jsonResponse(crudSequence.createdQ12, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(jsonResponse([crudSequence.createdQ12, crudSequence.orderedOpt]));

    const editor = render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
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
      `GET ${surveyUrl}`,
      `PATCH ${surveyUrl}/10`,
      `POST ${surveyUrl}/10/options`,
      `PATCH ${surveyUrl}/10/options/100`,
      `DELETE ${surveyUrl}/10/options/101`,
      `PUT ${surveyUrl}/10/options/order`,
      `POST ${surveyUrl}`,
      `DELETE ${surveyUrl}/11`,
      `PUT ${surveyUrl}/order`,
    ]);
    expect(fetchMock.mock.calls[8][1]?.headers).toEqual({
      'X-XSRF-TOKEN': 'csrf+42',
      'Content-Type': 'application/json',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
    expect(await screen.findByText('Изменений нет.')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(11);
    expect(fetchMock.mock.calls[7][1]?.body).toBe(JSON.stringify({ ids: [103, 100] }));
    expect(fetchMock.mock.calls[10][1]?.body).toBe(JSON.stringify({ ids: [12, 10] }));

    editor.unmount();
    fetchMock.mockResolvedValueOnce(
      jsonResponse([crudSequence.createdQ12, crudSequence.orderedOpt]),
    );
    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue('Новый вопрос');
    expect(questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
      'Новый вопрос',
    );
    expect(questionGroup(2).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
      'Изменённый вопрос',
    );
    expect(questionGroup(2).getByRole('textbox', { name: 'Вариант 1' })).toHaveValue('Иногда');
    expect(questionGroup(2).getByRole('textbox', { name: 'Вариант 2' })).toHaveValue('Точно да');
    expect(fetchMock).toHaveBeenCalledTimes(12);
    expect(fetchMock).toHaveBeenLastCalledWith(surveyUrl, {
      signal: expect.any(AbortSignal),
      cache: 'no-store',
    });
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
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse(first, 201))
      .mockResolvedValueOnce(new Response('internal-db-host', { status: 400 }))
      .mockImplementationOnce(async () => csrfResponse('csrf2'))
      .mockResolvedValueOnce(jsonResponse([first]))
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
      .mockResolvedValueOnce(jsonResponse([]))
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
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));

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
      .mockResolvedValueOnce(jsonResponse([]))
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

describe('SurveyQuestionsSection: потеря подтверждения POST и DELETE (дефект 2)', () => {
  it('при потере подтверждения POST блокирует повторный POST, сохраняет ввод и даёт загрузить сервер', async () => {
    const serverCreated = {
      id: 10,
      type: 'SINGLE_CHOICE',
      text: 'Созданный вопрос',
      options: [
        { id: 100, text: 'А' },
        { id: 101, text: 'Б' },
      ],
    };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return csrfResponse();
      if (method === 'GET' && url === surveyUrl) {
        const postCount = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST').length;
        return jsonResponse(postCount > 0 ? [serverCreated] : []);
      }
      if (method === 'POST' && url === surveyUrl) {
        throw new TypeError('Network lost after server commit');
      }
      return jsonResponse(serverCreated, 201);
    });

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    addAndFillQuestion(1, 'Созданный вопрос', 'А', 'Б');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Чтобы не создать дубль');
    expect(screen.getByDisplayValue('Созданный вопрос')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить с сервера' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Принять версию с сервера' }));
    expect(await screen.findByDisplayValue('Созданный вопрос')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeEnabled();
  });

  it('при потере подтверждения DELETE вопроса и варианта сверяет сервер через GET без 404', async () => {
    const deleted = { q11: false, opt101: false };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return csrfResponse();
      if (method === 'GET') {
        const opts = deleted.opt101 ? [initialQ10.options[0]] : initialQ10.options;
        const q10 = { ...initialQ10, options: opts };
        return jsonResponse(deleted.q11 ? [q10] : [q10, initialQ11]);
      }
      if (url === `${surveyUrl}/10/options/101`) {
        deleted.opt101 = true;
        throw new TypeError('Network lost after option delete');
      }
      if (url === `${surveyUrl}/11`) {
        deleted.q11 = true;
        throw new TypeError('Network lost after question delete');
      }
      return new Response(null, { status: 404 });
    });

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue('Первый вопрос');
    fireEvent.click(questionGroup(1).getByRole('button', { name: 'Удалить вариант 2' }));
    fireEvent.click(questionGroup(2).getByRole('button', { name: 'Удалить вопрос 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(2);
  });
});

describe('SurveyQuestionsSection: потеря подтверждения POST посреди серии (дефект 2)', () => {
  it('после подтверждённого Q1 и оборванного POST Q2 не дублирует Q2 и сверяет порядок через GET', async () => {
    const serverList: unknown[] = [];
    const q1 = {
      id: 10,
      type: 'SINGLE_CHOICE',
      text: 'Первый в серии',
      options: [
        { id: 100, text: 'А' },
        { id: 101, text: 'Б' },
      ],
    };
    const q2 = {
      id: 11,
      type: 'SINGLE_CHOICE',
      text: 'Второй в серии',
      options: [
        { id: 110, text: 'В' },
        { id: 111, text: 'Г' },
      ],
    };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return csrfResponse();
      if (method === 'GET' && url === surveyUrl) return jsonResponse([...serverList]);
      if (method === 'POST' && url === surveyUrl) {
        if (serverList.length === 0) {
          serverList.push(q1);
          return jsonResponse(q1, 201);
        }
        serverList.push(q2);
        throw new TypeError('Connection reset after commit');
      }
      return new Response(null, { status: 404 });
    });

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    addAndFillQuestion(1, 'Первый в серии', 'А', 'Б');
    addAndFillQuestion(2, 'Второй в серии', 'В', 'Г');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Чтобы не создать дубль');
    expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
    expect(serverList).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить с сервера' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Принять версию с сервера' }));
    expect(await screen.findByDisplayValue('Первый в серии')).toBeVisible();
    expect(screen.getByDisplayValue('Второй в серии')).toBeVisible();
    expect(questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
      'Первый в серии',
    );
    expect(questionGroup(2).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
      'Второй в серии',
    );
  });
});

describe('SurveyQuestionsSection: обрыв тела ответа POST 201 (дефект 2)', () => {
  it('при обрыве тела ответа POST 201 тоже сверяет сервер через GET и блокирует дубль', async () => {
    let created = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return csrfResponse();
      if (method === 'GET' && url === surveyUrl) return jsonResponse(created ? [initialQ10] : []);
      if (method === 'POST' && url === surveyUrl) {
        created = true;
        return new Response('{"id":', {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 404 });
    });

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    addAndFillQuestion(1, 'Первый вопрос', 'Да', 'Нет');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Чтобы не создать дубль');
    expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
});

describe('SurveyQuestionsSection: конфликт двух вкладок (дефект 3)', () => {
  it('дефект 3a: при добавлении варианта в первой вкладке вторая останавливается до PATCH/DELETE', async () => {
    const tab1Updated = {
      ...initialQ10,
      options: [...initialQ10.options, { id: 102, text: 'Вариант из вкладки 1' }],
    };
    let getCount = 0;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return csrfResponse();
      if (method === 'GET' && url === surveyUrl) {
        getCount++;
        return jsonResponse([getCount === 1 ? initialQ10 : tab1Updated]);
      }
      return jsonResponse({ ...tab1Updated, text: 'Правка во вкладке 2' });
    });

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue('Первый вопрос');
    fireEvent.change(questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' }), {
      target: { value: 'Правка во вкладке 2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('изменены в другой вкладке');
    expect(screen.getByDisplayValue('Правка во вкладке 2')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('дефект 3b: при гонке во время POST варианта не путает ID и не перезаписывает чужой вариант', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return csrfResponse();
      if (method === 'GET' && url === surveyUrl) return jsonResponse([initialQ10]);
      if (method === 'POST' && url === `${surveyUrl}/10/options`) {
        return jsonResponse(
          {
            ...initialQ10,
            options: [
              ...initialQ10.options,
              { id: 102, text: 'Вариант C из вкладки 1' },
              { id: 103, text: 'Вариант D из вкладки 2' },
            ],
          },
          201,
        );
      }
      return jsonResponse(initialQ10);
    });

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue('Первый вопрос');
    fireEvent.click(questionGroup(1).getByRole('button', { name: 'Добавить вариант' }));
    fireEvent.change(questionGroup(1).getByRole('textbox', { name: 'Вариант 3' }), {
      target: { value: 'Вариант D из вкладки 2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('изменены в другой вкладке');
    expect(screen.getByDisplayValue('Вариант D из вкладки 2')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });
});

describe('SurveyQuestionsSection: блокировка перетаскивания и статус (дефект 5)', () => {
  it('во время сохранения отключает перетаскивание, не меняет порядок и сообщает статус родителю', async () => {
    let finishPatch!: (value: Response) => void;
    const pendingPatch = new Promise<Response>((resolve) => {
      finishPatch = resolve;
    });
    const onStatusChange = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return Promise.resolve(csrfResponse());
      if (method === 'GET' && url === surveyUrl) {
        return Promise.resolve(jsonResponse([initialQ10, initialQ11]));
      }
      return pendingPatch;
    });

    render(
      <SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} onStatusChange={onStatusChange} />,
    );
    await screen.findByDisplayValue('Первый вопрос');
    fireEvent.change(questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' }), {
      target: { value: 'Обновляется' },
    });
    expect(onStatusChange).toHaveBeenLastCalledWith({
      dirty: true,
      saving: false,
      hasError: false,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
    await screen.findByRole('button', { name: 'Сохраняем вопросы…' });
    expect(onStatusChange).toHaveBeenLastCalledWith({
      dirty: true,
      saving: true,
      hasError: false,
    });

    const handle = screen.getByText('Вопрос 1');
    expect(handle).toHaveAttribute('draggable', 'false');
    const dataTransfer = { effectAllowed: '', setData: vi.fn() };
    fireEvent.dragStart(handle, { dataTransfer });
    fireEvent.dragOver(screen.getByRole('group', { name: 'Вопрос 2' }), { dataTransfer });
    fireEvent.drop(screen.getByRole('group', { name: 'Вопрос 2' }), { dataTransfer });

    expect(questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
      'Обновляется',
    );
    finishPatch(jsonResponse({ ...initialQ10, text: 'Обновляется' }));
    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
    await waitFor(() =>
      expect(onStatusChange).toHaveBeenLastCalledWith({
        dirty: false,
        saving: false,
        hasError: false,
      }),
    );
  });
});

const seriesQ1 = {
  id: 10,
  type: 'SINGLE_CHOICE',
  text: 'Первый Q1',
  options: [
    { id: 100, text: 'А' },
    { id: 101, text: 'Б' },
  ],
};
const seriesQ2 = {
  id: 11,
  type: 'SINGLE_CHOICE',
  text: 'Второй Q2',
  options: [
    { id: 110, text: 'В' },
    { id: 111, text: 'Г' },
  ],
};

function mockLatePostCommit(http500: boolean) {
  let postCount = 0;
  let getAfterPost = 0;
  const serverDb: unknown[] = [];
  function handleGet() {
    if (postCount >= 2 && ++getAfterPost >= 3 && serverDb.length === 1) serverDb.push(seriesQ2);
    return jsonResponse([...serverDb]);
  }
  function handlePost() {
    if (++postCount === 1) {
      serverDb.push(seriesQ1);
      return jsonResponse(seriesQ1, 201);
    }
    if (http500) return new Response(null, { status: 500 });
    throw new TypeError('Connection dropped before late commit');
  }
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === csrfUrl) return csrfResponse();
    if (method === 'GET' && url === surveyUrl) return handleGet();
    if (method === 'POST' && url === surveyUrl) return handlePost();
    return new Response(null, { status: 404 });
  });
}

describe('регрессии reviewer-d15-006: поздняя фиксация POST (сценарий 1)', () => {
  it.each([
    ['HTTP 500', true],
    ['обрыв связи', false],
  ] as const)(
    'POST Q2 (%s): блокирует повтор до поздней фиксации на третьем GET и сохраняет Q3',
    async (_, http500) => {
      const fetchMock = mockLatePostCommit(http500);
      render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
      await screen.findByRole('button', { name: 'Сохранить вопросы' });
      addAndFillQuestion(1, 'Первый Q1', 'А', 'Б');
      addAndFillQuestion(2, 'Второй Q2', 'В', 'Г');
      addAndFillQuestion(3, 'Третий Q3', 'Д', 'Е');
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

      expect(await screen.findByRole('alert')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
      expect(screen.getByDisplayValue('Первый Q1')).toBeVisible();
      expect(screen.getByDisplayValue('Второй Q2')).toBeVisible();
      expect(screen.getByDisplayValue('Третий Q3')).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent('Запись ещё может зафиксироваться');
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));
      fireEvent.click(screen.getByRole('button', { name: 'Загрузить с сервера' }));
      const preview = await screen.findByRole('region', { name: 'Актуальная версия на сервере' });
      expect(within(preview).getByText(seriesQ1.text)).toBeVisible();
      expect(within(preview).queryByText(seriesQ2.text)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Оставить мой ввод' }));
      fireEvent.click(screen.getByRole('button', { name: 'Загрузить с сервера' }));
      expect(await screen.findByText(seriesQ2.text)).toBeVisible();
      expect(screen.getByDisplayValue('Третий Q3')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Принять версию с сервера' }));
      expect(screen.queryByDisplayValue('Третий Q3')).not.toBeInTheDocument();
      expect(screen.getByDisplayValue(seriesQ2.text)).toBeVisible();
      expect(fetchMock.mock.calls.slice(3).map(([, init]) => init?.method ?? 'GET')).toEqual([
        'POST',
        'POST',
        'GET',
        'GET',
        'GET',
      ]);
      const q2Posts = fetchMock.mock.calls.filter(
        ([u, init]) =>
          u === surveyUrl && init?.method === 'POST' && String(init.body).includes('Второй Q2'),
      );
      expect(q2Posts).toHaveLength(1);
    },
  );
});

describe('неопределённый POST варианта', () => {
  it('после POST варианта с HTTP 500 и изменения списка не повторяет запись до явной замены', async () => {
    const changed = {
      ...initialQ10,
      options: [...initialQ10.options, { id: 103, text: 'Серверный' }],
    };
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([initialQ10]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse([initialQ10]))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(jsonResponse([changed]))
      .mockResolvedValueOnce(jsonResponse([changed]));
    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue(initialQ10.text);
    fireEvent.click(screen.getByRole('button', { name: 'Добавить вариант' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Вариант 3' }), {
      target: { value: 'Локальный' },
    });
    const save = screen.getByRole('button', { name: 'Сохранить вопросы' });
    fireEvent.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent('список на сервере изменился');
    expect(save).toBeDisabled();
    fireEvent.click(save);
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить с сервера' }));
    const accept = await screen.findByRole('button', { name: 'Принять версию с сервера' });
    expect(screen.getByDisplayValue('Локальный')).toBeVisible();
    fireEvent.click(accept);
    expect(await screen.findByDisplayValue('Серверный')).toBeVisible();
    expect(screen.queryByDisplayValue('Локальный')).not.toBeInTheDocument();
    expect(request.mock.calls.slice(3).map(([url, init]) => [init?.method ?? 'GET', url])).toEqual([
      ['POST', surveyUrl + '/10/options'],
      ['GET', surveyUrl],
      ['GET', surveyUrl],
    ]);
  });

  it('при неопределённом POST варианта с неизменным GET тоже блокирует слепой повтор', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return csrfResponse();
      if (method === 'GET' && url === surveyUrl) return jsonResponse([initialQ10]);
      if (method === 'POST' && url === `${surveyUrl}/10/options`) {
        throw new TypeError('Dropped before option late commit');
      }
      return new Response(null, { status: 404 });
    });

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue('Первый вопрос');
    fireEvent.click(questionGroup(1).getByRole('button', { name: 'Добавить вариант' }));
    fireEvent.change(questionGroup(1).getByRole('textbox', { name: 'Вариант 3' }), {
      target: { value: 'Новый вариант' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
    expect(screen.getByDisplayValue('Новый вариант')).toBeVisible();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
});

describe('регрессии reviewer-d15-006: чужие текст и порядок с теми же ID (сценарий 2)', () => {
  it('не перезаписывает чужой текст и порядок вариантов с теми же ID после PATCH вопроса', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === csrfUrl) return csrfResponse();
      if (method === 'GET' && url === surveyUrl) return jsonResponse([initialQ10]);
      if (method === 'PATCH' && url === `${surveyUrl}/10`) {
        return jsonResponse({
          ...initialQ10,
          text: 'Новый заголовок Б',
          options: [
            { id: 101, text: 'Нет' },
            { id: 100, text: 'Точно да из А' },
          ],
        });
      }
      return jsonResponse(initialQ10);
    });

    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue('Первый вопрос');
    fireEvent.change(questionGroup(1).getByRole('textbox', { name: 'Текст вопроса' }), {
      target: { value: 'Новый заголовок Б' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('изменены в другой вкладке');
    expect(screen.getByDisplayValue('Новый заголовок Б')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
    expect(
      fetchMock.mock.calls.some(
        ([u, i]) => String(u).includes('/options/') && i?.method === 'PATCH',
      ),
    ).toBe(false);
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(false);
  });
});

function mockConflictReloadSeries() {
  let getStep = 0;
  const getResponses = [
    () => jsonResponse([]),
    () => jsonResponse([]),
    () => jsonResponse([seriesQ1, seriesQ2]),
    () => new Response('db-down', { status: 500 }),
  ];
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === csrfUrl) return csrfResponse();
    if (method === 'GET') {
      const fn = getResponses[getStep++];
      return fn ? fn() : jsonResponse([seriesQ1, seriesQ2]);
    }
    if (method === 'POST' && String(init?.body).includes('Первый Q1')) {
      return jsonResponse(seriesQ1, 201);
    }
    throw new TypeError('Dropped after Q2 commit');
  });
}

describe('регрессии reviewer-d15-006: сохранность остатка при конфликте (сценарий 3)', () => {
  it('сохраняет Q3 и локальную перестановку при сбое GET, отмене замены и заменяет лишь по решению', async () => {
    mockConflictReloadSeries();
    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Сохранить вопросы' });
    addAndFillQuestion(1, 'Первый Q1', 'А', 'Б');
    addAndFillQuestion(2, 'Второй Q2', 'В', 'Г');
    addAndFillQuestion(3, 'Остаток Q3', 'Д', 'Е');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вопросы' }));

    await screen.findByRole('alert');
    fireEvent.click(questionGroup(3).getByRole('button', { name: 'Переместить вопрос 3 вверх' }));
    expect(questionGroup(2).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
      'Остаток Q3',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить с сервера' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить');
    expect(questionGroup(2).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
      'Остаток Q3',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить с сервера' }));
    expect(await screen.findByRole('button', { name: 'Принять версию с сервера' })).toBeVisible();
    expect(screen.getByDisplayValue('Остаток Q3')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Оставить мой ввод' }));
    expect(questionGroup(2).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
      'Остаток Q3',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить с сервера' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Принять версию с сервера' }));
    expect(await screen.findByDisplayValue('Второй Q2')).toBeVisible();
    expect(screen.queryByDisplayValue('Остаток Q3')).not.toBeInTheDocument();
  });

  it('после неудачного обновления не заменяет ввод предыдущим снимком', async () => {
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse([]))
      .mockImplementationOnce(async () => csrfResponse())
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse([seriesQ1]))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(jsonResponse([seriesQ2]));
    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByRole('button', { name: 'Добавить вопрос' });
    addAndFillQuestion(1, 'Мой ввод', 'А', 'Б');
    const save = screen.getByRole('button', { name: 'Сохранить вопросы' });
    fireEvent.click(save);
    const reload = await screen.findByRole('button', { name: 'Загрузить с сервера' });
    fireEvent.click(reload);
    expect(await screen.findByText(seriesQ1.text)).toBeVisible();
    fireEvent.click(reload);
    await screen.findByText(/Не удалось загрузить актуальный список/);
    const accept = { name: 'Принять версию с сервера' };
    expect(screen.queryByRole('button', accept)).not.toBeInTheDocument();
    expect(screen.queryByText(seriesQ1.text)).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Мой ввод')).toBeVisible();
    expect(save).toBeDisabled();
    fireEvent.click(reload);
    fireEvent.click(await screen.findByRole('button', accept));
    expect(screen.getByDisplayValue(seriesQ2.text)).toBeVisible();
    expect(screen.queryByDisplayValue('Мой ввод')).not.toBeInTheDocument();
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
});

const readQuestions = 'GET ' + surveyUrl;
const beforeWrite = [readQuestions, 'GET ' + csrfUrl, readQuestions];

function sequence(calls: Parameters<typeof fetch>[]) {
  return calls.map(([url, init]) => (init?.method ?? 'GET') + ' ' + String(url));
}

function changeField(name: string, value: string) {
  fireEvent.change(questionGroup(1).getByRole('textbox', { name }), { target: { value } });
}

function moveSecondOption() {
  fireEvent.click(questionGroup(1).getByRole('button', { name: 'Переместить вариант 2 вверх' }));
}

it('сохраняет переход TEXT в множественный выбор и открывает поля и варианты в заданном порядке', async () => {
  const original = { id: 10, type: 'TEXT', text: 'Комментарий', options: [] };
  let stored: unknown = original;
  const read = async () => jsonResponse([stored, initialQ11]);
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(read)
    .mockImplementationOnce(async () => csrfResponse())
    .mockImplementationOnce(read)
    .mockImplementationOnce(async (_, init) => {
      const body = JSON.parse(String(init?.body)) as { options: string[] };
      stored = {
        ...body,
        id: original.id,
        options: body.options.map((text, i) => ({ id: 200 + i, text })),
      };
      return jsonResponse(stored);
    })
    .mockImplementation(read);

  const editor = render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
  expect(await screen.findByDisplayValue('Комментарий')).toBeVisible();
  fireEvent.change(questionGroup(1).getByRole('combobox'), {
    target: { value: 'MULTIPLE_CHOICE' },
  });
  changeField('Текст вопроса', 'Выберите дни');
  changeField('Вариант 1', 'Среда');
  changeField('Вариант 2', 'Вторник');
  moveSecondOption();
  fireEvent.click(questionGroup(1).getByRole('checkbox', { name: /Другое/ }));
  fireEvent.click(questionGroup(1).getByRole('checkbox', { name: 'Обязательный вопрос' }));
  save();
  expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
  expect(JSON.parse(String(request.mock.calls[3][1]?.body))).toEqual({
    type: 'MULTIPLE_CHOICE',
    text: 'Выберите дни',
    required: true,
    allowOther: true,
    options: ['Вторник', 'Среда'],
  });
  editor.unmount();

  render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
  expect(await screen.findByDisplayValue('Выберите дни')).toBeVisible();
  const first = questionGroup(1);
  expect(first.getByRole('combobox')).toHaveValue('MULTIPLE_CHOICE');
  expect(first.getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue('Выберите дни');
  expect(first.getByRole('checkbox', { name: /Другое/ })).toBeChecked();
  expect(first.getByRole('checkbox', { name: 'Обязательный вопрос' })).toBeChecked();
  expect(first.getByRole('textbox', { name: 'Вариант 1' })).toHaveValue('Вторник');
  expect(first.getByRole('textbox', { name: 'Вариант 2' })).toHaveValue('Среда');
  expect(questionGroup(2).getByRole('textbox', { name: 'Текст вопроса' })).toHaveValue(
    initialQ11.text,
  );
  expect(sequence(request.mock.calls)).toEqual([
    ...beforeWrite,
    'PATCH ' + surveyUrl + '/10',
    readQuestions,
  ]);
});

function loseOptionResponse(operation: 'PATCH' | 'PUT', failRead = false) {
  const stored = structuredClone(initialQ10);
  let writes = 0;
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
    if (input === csrfUrl) return csrfResponse();
    if (input === surveyUrl && (init.method ?? 'GET') === 'GET') {
      if (failRead && writes) return new Response(null, { status: 503 });
      return jsonResponse([stored]);
    }
    if (init.method !== operation) throw new Error('Неожиданный запрос');
    const body = JSON.parse(String(init.body)) as { text: string; ids: number[] };
    if (operation === 'PATCH') {
      stored.options[0].text = body.text;
    } else {
      stored.options = body.ids.map((id) => {
        const option = stored.options.find((item) => item.id === id);
        if (!option) throw new Error('Неизвестный вариант');
        return option;
      });
    }
    writes++;
    throw new TypeError('Соединение прервано после записи');
  });
  return { request, stored, writes: () => writes };
}

it.each(['PATCH', 'PUT'] as const)(
  'после потери ответа %s варианта сверяет сохранённое через GET и не повторяет запись',
  async (operation) => {
    const server = loseOptionResponse(operation);
    render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
    await screen.findByDisplayValue('Первый вопрос');
    const rename = operation === 'PATCH';
    if (rename) changeField('Вариант 1', 'Конечно');
    else moveSecondOption();
    save();
    expect(await screen.findByText('Вопросы сохранены.')).toBeVisible();
    const expected = rename
      ? [{ id: 100, text: 'Конечно' }, initialQ10.options[1]]
      : [...initialQ10.options].reverse();
    expect(server.stored.options).toEqual(expected);
    for (const [i, option] of expected.entries()) {
      expect(questionGroup(1).getByRole('textbox', { name: 'Вариант ' + (i + 1) })).toHaveValue(
        option.text,
      );
    }
    save();
    expect(await screen.findByText('Изменений нет.')).toBeVisible();
    expect(server.writes()).toBe(1);
    expect(JSON.parse(String(server.request.mock.calls[3][1]?.body))).toEqual(
      rename ? { text: 'Конечно' } : { ids: [101, 100] },
    );
    expect(sequence(server.request.mock.calls)).toEqual([
      ...beforeWrite,
      operation + ' ' + surveyUrl + '/10/options/' + (rename ? '100' : 'order'),
      readQuestions,
    ]);
  },
);

it('при отказе контрольного GET после PATCH сохраняет ввод и не отправляет оставшуюся перестановку', async () => {
  const server = loseOptionResponse('PATCH', true);
  render(<SurveyQuestionsSection surveyId="42" onExpired={vi.fn()} />);
  await screen.findByDisplayValue('Первый вопрос');
  changeField('Вариант 1', 'Конечно');
  moveSecondOption();
  save();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'не удалось проверить актуальное состояние',
  );
  expect(screen.getByRole('button', { name: 'Сохранить вопросы' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Загрузить с сервера' })).toBeVisible();
  expect(questionGroup(1).getByRole('textbox', { name: 'Вариант 2' })).toHaveValue('Конечно');
  expect(server.stored.options).toEqual([{ id: 100, text: 'Конечно' }, initialQ10.options[1]]);
  expect(server.writes()).toBe(1);
  expect(sequence(server.request.mock.calls)).toEqual([
    ...beforeWrite,
    'PATCH ' + surveyUrl + '/10/options/100',
    readQuestions,
  ]);
});
