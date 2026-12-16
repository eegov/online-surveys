import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, it, expect, vi } from 'vitest';
import App from '../App';

const draft = { id: 42, title: 'Расписание', description: null };
const url = '/api/surveys/42';
const question = { id: 5, type: 'TEXT', text: 'Когда?', options: [] };
function button(name: string) {
  return screen.getByRole('button', { name });
}
function read(path: RequestInfo | URL, create: boolean) {
  if (path === url) return Response.json(draft);
  if (path === url + '/questions') return Response.json(create ? [] : [question]);
  throw Error(String(path));
}
function open(create = false, rejected = '') {
  document.cookie = 'XSRF-TOKEN=demo; path=/';
  const writes: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init = {}) => {
    if (path === '/api/auth/me') return Response.json({ id: 1, email: 'demo@example.org' });
    if (path === '/api/auth/csrf') return new Response(null, { status: 204 });
    if (path === url + '/publication')
      return Response.json({ surveyId: 42, status: 'DRAFT', publicId: null, publicPath: null });
    if ((init.method ?? 'GET') !== 'GET') {
      writes.push(init.method + ' ' + String(path));
      if (path === rejected) return new Response(null, { status: 400 });
      if (path === '/api/surveys') return Response.json(draft, { status: 201 });
      return Response.json({
        ...(path === url ? draft : question),
        ...JSON.parse(String(init.body)),
      });
    }
    return read(path, create);
  });
  render(
    <MemoryRouter initialEntries={[create ? '/surveys/new' : '/surveys/42/edit']}>
      <App />
    </MemoryRouter>,
  );
  return writes;
}
afterEach(() => {
  vi.restoreAllMocks();
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});

it('после создания переводит фокус к добавлению вопроса и оставляет название доступным', async () => {
  const writes = open(true);
  fireEvent.change(await screen.findByLabelText('Название опроса'), {
    target: { value: draft.title },
  });
  await act(async () => {
    fireEvent.click(button('Создать черновик'));
  });
  await screen.findByText('Добавить вопрос');
  expect(button('Добавить вопрос')).toHaveFocus();
  expect(screen.getByDisplayValue(draft.title)).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(writes).toEqual(['POST /api/surveys']);
});

async function edit(rejected = '') {
  const writes = open(false, rejected);
  fireEvent.change(await screen.findByDisplayValue('Когда?'), { target: { value: 'Где?' } });
  fireEvent.change(screen.getByDisplayValue(draft.title), { target: { value: 'Встреча' } });
  expect(button('Сохранить только настройки')).toBeEnabled();
  fireEvent.click(button('Сохранить всё'));
  return writes;
}

it('сохраняет название и вопрос одним действием и разрешает публикацию', async () => {
  const writes = await edit();
  await waitFor(() => expect(button('Опубликовать опрос')).toBeEnabled());
  expect(writes).toEqual(['PATCH ' + url, 'PATCH ' + url + '/questions/5']);
  expect(screen.getByDisplayValue('Где?')).toBeVisible();
  expect(screen.getByDisplayValue('Встреча')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Обновить состояние' })).toBeNull();
});

it('при отказе сохранения названия не отправляет вопрос и сохраняет оба поля', async () => {
  const writes = await edit(url);
  await screen.findByText('Проверьте название и описание опроса.');
  expect(writes).toEqual(['PATCH ' + url]);
  expect(screen.getByDisplayValue('Где?')).toBeVisible();
  expect(screen.getByDisplayValue('Встреча')).toBeVisible();
  expect(button('Опубликовать опрос')).toBeDisabled();
  expect(button('Сохранить всё')).toBeEnabled();
});

it('после отказа сохранения вопроса повторяет только его запись', async () => {
  const writes = await edit(url + '/questions/5');
  await screen.findByRole('alert');
  expect(screen.getByDisplayValue('Где?')).toBeVisible();
  expect(button('Опубликовать опрос')).toBeDisabled();
  fireEvent.click(button('Сохранить вопросы'));
  await waitFor(() =>
    expect(writes).toEqual([
      'PATCH ' + url,
      'PATCH ' + url + '/questions/5',
      'PATCH ' + url + '/questions/5',
    ]),
  );
});
