import { exactId } from './longId';
import { describe, expect, it, vi } from 'vitest';
import { fetchSurveys } from './surveys';

const survey = {
  id: '9223372036854775807',
  title: 'Выбор темы',
  status: 'DRAFT',
  completedCount: 0,
};

function load(response: Response) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
  return fetchSurveys(new AbortController().signal, 1);
}

describe('GET /api/surveys', () => {
  it('сохраняет точный строковый id и счётчик сервера', async () => {
    const rows = [survey, { ...survey, id: 2, status: 'CLOSED', completedCount: 17 }];
    await expect(load(Response.json(rows))).resolves.toEqual(rows);
  });

  it.each([401, 409, 403, 404, 500, 201])('не читает тело ошибки %i', async (status) => {
    const response = Response.json({ message: 'internal-host' }, { status });
    if (status === 401 || status === 409) await expect(load(response)).resolves.toBeNull();
    else await expect(load(response)).rejects.toThrow('Не удалось загрузить опросы');
    expect(response.bodyUsed).toBe(false);
  });

  it.each(
    [
      null,
      {},
      [survey, null],
      [{ ...survey, id: '' }],
      [{ ...survey, id: '9223372036854775808' }],
      [
        { ...survey, id: 1 },
        { ...survey, id: '1' },
      ],
      [{ ...survey, title: ' ' }],
      [{ ...survey, status: 'OPEN' }],
      [{ ...survey, status: 'constructor' }],
      [{ ...survey, completedCount: -1 }],
      [{ ...survey, completedCount: 0.1 }],
      [{ ...survey, completedCount: '2' }],
    ].map((body) => ({ body })),
  )('отклоняет ответ $body', async ({ body }) => {
    await expect(load(Response.json(body))).rejects.toThrow();
  });
});

it('читает соседние числовые Long из JSON без округления и потери строк', async () => {
  const ids = ['9007199254740992', '9007199254740993', '9223372036854775807'];
  const rows = ids.map((id) => ({ ...survey, id }));
  const body = ids.map(
    (id) => `{"id":${id},"title":"Выбор темы","status":"DRAFT","completedCount":0}`,
  );
  await expect(load(new Response('[' + body.join(',') + ']'))).resolves.toEqual(rows);
});

it('отклоняет числовой id вне Long и дробную запись', async () => {
  for (const id of ['9223372036854775808', '12.0000000000000001']) {
    const body = `[{"id":${id},"title":"Тема","status":"DRAFT","completedCount":0}]`;
    await expect(load(new Response(body))).rejects.toThrow('Некорректный список');
  }
});

it('отклоняет небезопасное число без исходной записи JSON', () => {
  expect(exactId('id', Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
});
