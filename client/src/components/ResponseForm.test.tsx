import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ResponseForm } from './ResponseForm';
import type { ResponseAnswer, ResponseQuestion, ResponseSurvey } from './response';

const single = {
  id: 8,
  type: 'SINGLE_CHOICE',
  text: 'Как часто?',
  required: true,
  allowOther: true,
  options: [
    { id: 7, text: 'Каждый день' },
    { id: 4, text: 'По выходным' },
  ],
} as const;
const multiple = {
  id: 3,
  type: 'MULTIPLE_CHOICE',
  text: 'Что читаете?',
  required: true,
  allowOther: true,
  options: [
    { id: 20, text: 'Статьи' },
    { id: 11, text: 'Книги' },
  ],
} as const;
const text = { id: 6, type: 'TEXT', text: 'Есть пожелания?', required: false } as const;
const survey: ResponseSurvey = {
  id: 1,
  title: 'Чтение',
  description: 'Опрос читателей',
  questions: [single, multiple, text],
};

function show(questions: readonly ResponseQuestion[] = survey.questions) {
  const submit = vi.fn<(answers: ResponseAnswer[]) => Promise<void>>().mockResolvedValue(undefined);
  const view = render(<ResponseForm survey={{ ...survey, questions }} onSubmit={submit} />);
  return { submit, ...view };
}

function send() {
  fireEvent.click(screen.getByRole('button', { name: /Отправить ответы|Повторить отправку/ }));
}

function write(value: string, name = 'Ваш ответ') {
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
}

function select(name: string) {
  fireEvent.click(screen.getByLabelText(name));
}

async function thankYou() {
  expect(await screen.findByRole('status')).toHaveTextContent('Спасибо!');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
}

describe('Вопросы и ответы', () => {
  it('показывает вопросы и варианты в порядке автора, отправляет выбранные строки в том же порядке', async () => {
    const { submit } = show();
    expect(screen.getByRole('heading')).toHaveTextContent(survey.title);
    expect(screen.getByText('Опрос читателей')).toBeInTheDocument();
    expect(
      screen
        .getAllByRole('group', { name: /^\d/ })
        .map((field) => field.querySelector('legend')?.textContent),
    ).toEqual(['1. Как часто?', '2. Что читаете?', '3. Есть пожелания?']);
    expect(screen.getAllByRole('radio').map((input) => input.parentElement?.textContent)).toEqual([
      'Каждый день',
      'По выходным',
      'Другое',
    ]);
    select('Книги');
    select('Статьи');
    select('По выходным');
    write('  Больше журналов  ');
    send();
    expect(submit).toHaveBeenCalledWith([
      { questionId: 8, optionId: 4 },
      { questionId: 3, optionId: 20 },
      { questionId: 3, optionId: 11 },
      { questionId: 6, textValue: 'Больше журналов' },
    ]);
    await thankYou();
  });

  it('не отправляет пустые обязательные поля, переводит фокус к первой ошибке', () => {
    const { submit } = show([single, multiple, { ...text, required: true }]);
    write('  ');
    send();
    expect(screen.getAllByRole('alert')).toHaveLength(3);
    expect(screen.getByLabelText('Каждый день')).toHaveFocus();
    select('Каждый день');
    select('Книги');
    send();
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(screen.getByRole('group', { name: /Пожелания/i })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    write('Журналы');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  it('позволяет пропустить необязательные вопросы, включая ответ со снятым выбором', async () => {
    const { submit } = show([
      { ...single, required: false, allowOther: false },
      { ...multiple, required: false, allowOther: false },
      text,
    ]);
    expect(screen.queryByText('Другое')).not.toBeInTheDocument();
    select('По выходным');
    fireEvent.click(screen.getByRole('button', { name: 'Снять выбор' }));
    expect(screen.getByLabelText('Каждый день')).toHaveFocus();
    select('Статьи');
    select('Статьи');
    send();
    expect(submit).toHaveBeenCalledWith([]);
    await thankYou();
  });

  it('не создаёт прохождение при закрытии формы в процессе заполнения', () => {
    const { submit, unmount } = show();
    select('Каждый день');
    write('Не отправлено');
    unmount();
    expect(submit).not.toHaveBeenCalled();
  });

  it('не даёт отправить опрос без вопросов', () => {
    const { submit } = show([]);
    expect(screen.getByRole('status')).toHaveTextContent('нет вопросов');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });
});

describe('Вариант «Другое»', () => {
  it('заменяет одиночный выбор текстом и требует непустое пояснение', async () => {
    const { submit } = show([single]);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    select('Каждый день');
    select('Другое');
    write('   ', 'Ваш вариант');
    send();
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Уточните');
    write('Утром', 'Ваш вариант');
    send();
    expect(submit).toHaveBeenCalledWith([{ questionId: 8, textValue: 'Утром' }]);
    await thankYou();
  });

  it('не отправляет скрытый текст при возвращении к обычному варианту', async () => {
    const { submit } = show([single]);
    select('Другое');
    write('Редко', 'Ваш вариант');
    select('Каждый день');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    send();
    expect(submit).toHaveBeenCalledWith([{ questionId: 8, optionId: 7 }]);
    await thankYou();
  });

  it('добавляет текст отдельной строкой при множественном выборе', async () => {
    const { submit } = show([multiple]);
    select('Статьи');
    select('Другое');
    send();
    expect(submit).not.toHaveBeenCalled();
    write('Газеты', 'Ваш вариант');
    send();
    expect(submit).toHaveBeenCalledWith([
      { questionId: 3, optionId: 20 },
      { questionId: 3, textValue: 'Газеты' },
    ]);
    await thankYou();
  });
});

describe('Отправка', () => {
  it('блокирует повторный submit и изменение ответа, ждёт подтверждения', async () => {
    const { submit } = show([text]);
    let finish!: () => void;
    submit.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const form = screen.getByRole('button').closest('form')!;
    write('Да');
    send();
    fireEvent.submit(form);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Отправляем…' })).toBeDisabled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await act(async () => finish());
    await thankYou();
    expect(screen.getByRole('status')).toHaveFocus();
  });

  it('при отказе не раскрывает деталей и сохраняет ответы для повтора', async () => {
    const { submit } = show();
    submit.mockRejectedValueOnce(new Error('PRIVATE'));
    select('По выходным');
    select('Статьи');
    write('Пожелание');
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent('остались в форме');
    expect(screen.queryByText(/PRIVATE/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('По выходным')).toBeChecked();
    expect(screen.getByLabelText('Статьи')).toBeChecked();
    expect(screen.getByRole('textbox')).toHaveValue('Пожелание');
    send();
    await thankYou();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
  });

  it('при смене опроса не переносит ответы и запоздалый результат предыдущей отправки', async () => {
    const { submit, rerender } = show([text]);
    let finish!: () => void;
    submit.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    write('Старое значение');
    send();
    rerender(<ResponseForm survey={{ ...survey, id: 2 }} onSubmit={submit} />);
    await act(async () => finish());
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.getByRole('button')).toBeEnabled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

it.each(['Ваш ответ', 'Ваш вариант'])(
  'отклоняет слишком большую вставку без потери ввода: %s',
  (name) => {
    const { submit } = show(name === 'Ваш ответ' ? [text] : [single]);
    if (name === 'Ваш вариант') select('Другое');
    const field = screen.getByRole('textbox', { name });
    write('Начало', name);
    expect(fireEvent.paste(field, { clipboardData: { getData: () => 'я'.repeat(100000) } })).toBe(
      false,
    );
    expect(field).toHaveValue('Начало');
    expect(screen.getByRole('alert')).toHaveTextContent('не вставлен');
    expect(field).toHaveAttribute('maxlength', '4000');
    write('😀'.repeat(2000), name);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  },
);

it('учитывает выделение и переносы строк при вставке', () => {
  show([text]);
  const field = screen.getByRole<HTMLTextAreaElement>('textbox');
  write('а'.repeat(4000));
  field.setSelectionRange(0, 2);
  expect(fireEvent.paste(field, { clipboardData: { getData: () => 'б\r\n' } })).toBe(true);
  expect(fireEvent.paste(field, { clipboardData: { getData: () => 'б\r\nг' } })).toBe(false);
});
