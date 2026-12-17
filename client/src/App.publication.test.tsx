import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';

const draft = { surveyId: 42, status: 'DRAFT', publicId: null, publicPath: null };
const live = { surveyId: 42, status: 'PUBLISHED', publicId: 'demo', publicPath: '/s/demo' };
const button = (name: string) => screen.getByRole('button', { name });
const publish = 'Опубликовать опрос';
const refresh = 'Обновить состояние';
const title = () => screen.getByLabelText('Название опроса');
function expectSettingsLocked() {
  for (const name of ['Один раз', 'N раз', 'Без ограничения']) {
    expect(screen.getByRole('radio', { name })).toBeDisabled();
  }
  expect(screen.getByRole('radio', { name: 'Открытый' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: 'Только для авторизованных' })).toBeDisabled();
}

function metadataOnly() {
  expectSettingsLocked();
  expect(title()).not.toHaveAttribute('readonly');
  expect(screen.getByLabelText('Описание')).not.toHaveAttribute('readonly');
  expect(button('Сохранить изменения')).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Удалить опрос' })).toBeNull();
  expect(button('Сохранить вопросы')).toBeDisabled();
  expect(screen.getByDisplayValue('Вопрос')).toBeDisabled();
}
function locked() {
  expectSettingsLocked();
  expect(title()).toHaveAttribute('readonly');
  expect(screen.getByLabelText('Описание')).toHaveAttribute('readonly');
  expect(button('Сохранить изменения')).toBeDisabled();
  expect(button('Удалить опрос')).toBeDisabled();
  expect(button('Сохранить вопросы')).toBeDisabled();
  expect(screen.getByDisplayValue('Вопрос')).toBeDisabled();
}

afterEach(() => {
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; path=/';
});

const questions = [
  {
    id: 10,
    type: 'SINGLE_CHOICE',
    text: 'Вопрос',
    options: [
      { id: 1, text: 'Да' },
      { id: 2, text: 'Нет' },
    ],
  },
];
async function setup(
  initial = Response.json(draft),
  loaded = Promise.resolve(Response.json(questions)),
) {
  document.cookie = 'XSRF-TOKEN=test; path=/';
  const actions = vi.fn<() => Promise<Response>>();
  const status = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(initial);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => {
    if (path === '/api/surveys') return Response.json([]);
    if (path === '/api/auth/me') return Response.json({ id: 1, login: 'one@example.org' });
    if (path === '/api/auth/csrf') return new Response(null, { status: 204 });
    if (path === '/api/surveys/42')
      return Response.json({ id: 42, title: 'Тема', description: null, attemptLimit: 2 });
    if (path === '/api/surveys/42/questions') return loaded;
    if (path === '/api/surveys/42/publication') return status();
    return actions();
  });
  await act(async () => {
    render(
      <MemoryRouter initialEntries={['/surveys/42/edit']}>
        <App />
      </MemoryRouter>,
    );
  });
  if (initial.ok) await screen.findByText('Статус:');
  else await screen.findByRole('alert');
  return { actions, status };
}

it('блокирует публикацию при смене режима и не отправляет его после публикации в другой вкладке', async () => {
  const { status } = await setup();
  const restricted = screen.getByRole('radio', { name: 'Только для авторизованных' });
  expect(screen.getByLabelText('Число прохождений')).toHaveValue('2');
  fireEvent.click(screen.getByRole('radio', { name: 'Без ограничения' }));
  expect(button(publish)).toBeDisabled();
  fireEvent.click(screen.getByRole('radio', { name: 'N раз' }));
  fireEvent.change(screen.getByLabelText('Число прохождений'), { target: { value: '2' } });
  expect(button(publish)).toBeEnabled();
  fireEvent.click(restricted);
  expect(restricted).toBeChecked();
  expect(button(publish)).toBeDisabled();
  status.mockResolvedValueOnce(Response.json(live));
  fireEvent(document, new Event('visibilitychange'));
  await screen.findByRole('button', { name: 'Закрыть приём ответов' });
  expectSettingsLocked();
  expect(restricted).not.toBeChecked();
  expect(screen.getByLabelText('Число прохождений')).toHaveValue('2');
  expect(screen.getByLabelText('Число прохождений')).toBeDisabled();
  fireEvent.change(title(), { target: { value: 'Смена' } });
  fireEvent.click(button('Сохранить изменения'));
  await screen.findByRole('heading', { name: 'Мои опросы' });
  const patch = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ title: 'Смена', description: null });
});

it('блокирует публикацию при вводе и правки во время публикации, закрытия и обновления', async () => {
  const { actions, status } = await setup();
  fireEvent.change(title(), { target: { value: 'Другая' } });
  expect(button(publish)).toBeDisabled();
  fireEvent.change(title(), { target: { value: 'Тема' } });
  let finish!: (value: Response) => void;
  actions.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(button(publish));
  locked();
  await act(async () => finish(Response.json(live)));
  const close = await screen.findByRole('button', { name: 'Закрыть приём ответов' });
  metadataOnly();
  const closed = { ...live, status: 'CLOSED' };
  actions.mockResolvedValueOnce(Response.json(closed));
  fireEvent.click(close);
  await screen.findByRole('button', { name: 'Открыть приём снова' });
  metadataOnly();
  status.mockResolvedValueOnce(Response.json(closed));
  fireEvent(document, new Event('visibilitychange'));
  expect(button('Сохранить вопросы')).toBeDisabled();
  await screen.findByRole('button', { name: 'Открыть приём снова' });
  metadataOnly();
});

it('при 409 и сбое сверки запрещает запись до подтверждения черновика', async () => {
  const { actions, status } = await setup();
  actions.mockResolvedValueOnce(new Response(null, { status: 409 }));
  status.mockRejectedValueOnce(new TypeError());
  fireEvent.click(button(publish));
  await screen.findByText(/Статус не подтверждён/);
  locked();
  expect(button(publish)).toBeDisabled();
  status.mockResolvedValueOnce(Response.json(draft));
  fireEvent.click(button(refresh));
  await screen.findByRole('button', { name: publish });
  expect(button('Сохранить изменения')).toBeEnabled();
});

it('закрывает редактор при потере доступа', async () => {
  const { actions } = await setup();
  actions.mockResolvedValueOnce(new Response(null, { status: 404 }));
  fireEvent.click(button(publish));
  await screen.findByText('Опрос недоступен.');
  expect(screen.queryByDisplayValue('Тема')).toBeNull();
});

it('после отказа 400 снова разрешает редактирование', async () => {
  const { actions } = await setup();
  actions.mockResolvedValueOnce(new Response(null, { status: 400 }));
  fireEvent.click(button(publish));
  await screen.findByRole('alert');
  expect(button('Сохранить изменения')).toBeEnabled();
});
it('при недоступном статусе блокирует правки до успешной повторной загрузки', async () => {
  const { status } = await setup(new Response(null, { status: 500 }));
  expect(title()).toHaveAttribute('readonly');
  expect(button('Сохранить изменения')).toBeDisabled();
  expect(button('Удалить опрос')).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Сохранить вопросы' })).toBeNull();
  status.mockResolvedValueOnce(Response.json(draft));
  fireEvent.click(button('Повторить загрузку'));
  await screen.findByRole('button', { name: publish });
  expect(title()).not.toHaveAttribute('readonly');
});
it('не публикует при загрузке, пустом списке и правке вопросов', async () => {
  let finish!: (r: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  await setup(Response.json(draft), pending);
  expect(button(publish)).toBeDisabled();
  await act(async () => finish(Response.json([])));
  expect(button(publish)).toBeDisabled();
  fireEvent.click(button('Добавить вопрос'));
  expect(button(publish)).toBeDisabled();
});

it('не публикует при несохранённой правке загруженного вопроса', async () => {
  await setup();
  expect(button(publish)).toBeEnabled();
  fireEvent.change(screen.getByDisplayValue('Вопрос'), { target: { value: 'Изменённый' } });
  expect(button(publish)).toBeDisabled();
});
it.each([live, { ...live, status: 'CLOSED' }])(
  'редактирует название и описание при $status без запроса вопросов',
  async (publication) => {
    await setup(Response.json(publication));
    expectSettingsLocked();
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.some(([path]) => String(path).endsWith('/questions'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Удалить опрос' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Добавить вопрос' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.change(title(), { target: { value: 'Другое название' } });
    fireEvent.change(screen.getByLabelText('Описание'), { target: { value: 'Новое описание' } });
    fireEvent.click(screen.getByRole('link', { name: 'Мои опросы' }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(title()).toHaveValue('Другое название');
    fireEvent.click(button('Сохранить изменения'));
    await screen.findByRole('heading', { name: 'Мои опросы' });
    const patch = calls.find(([, init]) => init?.method === 'PATCH');
    expect(patch?.[0]).toBe('/api/surveys/42');
    expect(patch?.[1]?.headers).toMatchObject({ 'X-Expected-User-Id': '1' });
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({
      title: 'Другое название',
      description: 'Новое описание',
    });
    expect(calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  },
);
