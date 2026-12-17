import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { QuestionEditor, type ChoiceQuestion, type EditorQuestion } from './QuestionEditor';

const initial: ChoiceQuestion[] = [
  {
    id: 1,
    type: 'SINGLE_CHOICE',
    text: 'Время года?',
    allowOther: false,
    required: false,
    options: [
      { id: 11, text: 'Зима' },
      { id: 12, text: 'Лето' },
    ],
  },
  {
    id: 2,
    type: 'MULTIPLE_CHOICE',
    text: 'Дни недели?',
    allowOther: false,
    required: false,
    options: [
      { id: 21, text: 'Среда' },
      { id: 22, text: 'Пятница' },
    ],
  },
];

function edit(data: EditorQuestion[] = initial) {
  let saved = data;
  function Form() {
    const [questions, setQuestions] = useState(data);
    return (
      <QuestionEditor
        questions={questions}
        onChange={(next) => {
          saved = next;
          setQuestions(next);
        }}
      />
    );
  }
  const view = render(
    <form>
      <Form />
    </form>,
  );
  return { saved: () => saved, unmount: view.unmount, form: view.container.querySelector('form')! };
}

function choice(question: EditorQuestion) {
  if (question.type === 'TEXT') throw new Error('Ожидался вопрос с вариантами');
  return question;
}

function question(index: number) {
  return within(screen.getByRole('group', { name: 'Вопрос ' + index }));
}

function click(name: string, index = 1) {
  fireEvent.click(question(index).getByRole('button', { name }));
}

function drag(from: HTMLElement, to: HTMLElement) {
  const dataTransfer = { setData: vi.fn() };
  fireEvent.dragStart(from, { dataTransfer });
  fireEvent.dragOver(to, { dataTransfer });
  fireEvent.drop(to, { dataTransfer });
  fireEvent.dragEnd(from, { dataTransfer });
}

describe.each([
  { name: 'Текст вопроса', limit: 1000, missing: 'Введите текст вопроса.' },
  { name: 'Вариант 1', limit: 500, missing: 'Введите текст варианта ответа.' },
])('Проверка поля $name', ({ name, limit, missing }) => {
  it('показывает ошибку при проверке и оставляет промежуточный ввод без изменений', () => {
    const { form, saved } = edit();
    const field = question(1).getByRole('textbox', { name });
    const spaces = ' \t\u001c\u2003\u3000 ';
    fireEvent.change(field, { target: { value: spaces } });
    expect(field).toHaveValue(spaces);
    expect(name === 'Вариант 1' ? choice(saved()[0]).options[0].text : saved()[0].text).toBe(
      spaces,
    );
    expect(screen.queryByText(missing)).not.toBeInTheDocument();
    fireEvent.invalid(field);
    expect(form.checkValidity()).toBe(false);
    expect(field).toHaveAccessibleDescription(missing);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(field, { target: { value: ' Текст ' } });
    expect(form.checkValidity()).toBe(true);
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(field).not.toHaveAttribute('aria-describedby');
    expect(field).toHaveValue(' Текст ');
  });

  it('считает кодовые точки после Java strip, сохраняет внутренние пробелы', () => {
    const { form } = edit();
    const field = question(1).getByRole('textbox', { name });
    const longest = '😀'.repeat(limit - 2) + ' я';
    fireEvent.change(field, { target: { value: ' \u2003' + longest + '\u3000 ' } });
    expect(form.checkValidity()).toBe(true);
    fireEvent.change(field, { target: { value: longest + '😀' } });
    expect(field).toHaveValue(longest + '😀');
    fireEvent.invalid(field);
    expect(form.checkValidity()).toBe(false);
    expect(field).toHaveAccessibleDescription('Сократите текст до ' + limit + ' символов.');
    fireEvent.change(field, { target: { value: longest } });
    expect(form.checkValidity()).toBe(true);
  });

  it('учитывает неразрывный пробел на границе длины как Java strip', () => {
    const { form } = edit();
    const field = question(1).getByRole('textbox', { name });
    fireEvent.change(field, { target: { value: 'я'.repeat(limit) + '\u00a0' } });
    expect(field).toBeInvalid();
    fireEvent.change(field, { target: { value: 'я'.repeat(limit) + ' ' } });
    expect(form.checkValidity()).toBe(true);
  });
});
describe('Редактирование', () => {
  it('создаёт пустые поля со стабильными идентификаторами и ограничениями V1', () => {
    const { saved } = edit([]);
    const add = screen.getByRole('button', { name: 'Добавить вопрос' });
    fireEvent.click(add);
    const field = question(1).getByRole('textbox', { name: 'Текст вопроса' });
    expect(field).toHaveFocus();
    expect(field).toBeRequired();
    expect(field).not.toHaveAttribute('maxlength');
    const first = choice(saved()[0]);
    expect(first.type).toBe('SINGLE_CHOICE');
    expect(first.allowOther).toBe(false);
    expect(first.required).toBe(false);
    expect(question(1).getByRole('checkbox', { name: 'Обязательный вопрос' })).not.toBeChecked();
    expect(
      question(1).getByRole('checkbox', { name: 'Разрешить свой ответ «Другое»' }),
    ).not.toBeChecked();
    expect(first.options).toHaveLength(2);
    expect(first.options[0].id).not.toBe(first.options[1].id);
    const option = question(1).getByRole('textbox', { name: 'Вариант 1' });
    expect(option).not.toHaveAttribute('maxlength');
    expect(option).toBeRequired();
    fireEvent.change(field, { target: { value: 'Где?' } });
    fireEvent.change(option, { target: { value: 'Здесь' } });
    fireEvent.change(question(1).getByRole('combobox'), { target: { value: 'MULTIPLE_CHOICE' } });
    fireEvent.click(add);
    expect(saved()[0]).toEqual({
      ...first,
      text: 'Где?',
      type: 'MULTIPLE_CHOICE',
      options: [{ ...first.options[0], text: 'Здесь' }, first.options[1]],
    });
    expect(saved()[1].id).not.toBe(first.id);
  });

  it('изменяет полученные данные только через onChange', () => {
    const onChange = vi.fn();
    render(<QuestionEditor questions={initial} onChange={onChange} />);
    fireEvent.change(question(2).getByRole('combobox'), { target: { value: 'SINGLE_CHOICE' } });
    expect(onChange).toHaveBeenCalledWith([initial[0], { ...initial[1], type: 'SINGLE_CHOICE' }]);
    expect(question(2).getByRole('combobox')).toHaveValue('MULTIPLE_CHOICE');
    expect(initial[1].type).toBe('MULTIPLE_CHOICE');
  });

  it('добавляет и удаляет варианты только у выбранного вопроса, оставляет минимум один', () => {
    const { saved } = edit();
    click('Добавить вариант', 2);
    expect(question(2).getByRole('textbox', { name: 'Вариант 3' })).toHaveFocus();
    click('Удалить вариант 1', 2);
    click('Удалить вариант 2', 2);
    expect(question(2).getByRole('button', { name: 'Удалить вариант 1' })).toBeDisabled();
    expect(saved()[1].options).toEqual([initial[1].options[1]]);
    expect(saved()[0]).toEqual(initial[0]);
  });

  it('позволяет исправить входной вопрос без вариантов', () => {
    const { saved } = edit([{ ...initial[0], options: [] }]);
    expect(screen.getByRole('alert')).toHaveTextContent('Добавьте хотя бы один вариант');
    click('Добавить вариант');
    expect(saved()[0].options).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('при удалении переводит фокус на оставшийся вопрос или кнопку добавления', () => {
    const { saved } = edit();
    click('Удалить вопрос 1');
    expect(saved()).toEqual([initial[1]]);
    expect(question(1).getByRole('textbox', { name: 'Текст вопроса' })).toHaveFocus();
    click('Удалить вопрос 1');
    expect(saved()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Добавить вопрос' })).toHaveFocus();
  });
});

describe('Объявления о перестановке при одинаковых названиях', () => {
  const identical = initial.map((item) => ({
    ...item,
    text: 'Вопрос',
    options: item.options.map((option) => ({ ...option, text: 'Ответ' })),
  }));

  it('обновляет статус при каждом переносе второго вопроса на первое место', () => {
    const { saved } = edit(identical);
    click('Переместить вопрос 2 вверх', 2);
    const status = screen.getByText(/Вопрос 2 перемещён на позицию 1/);
    const first = status.textContent;
    expect(saved()[0].id).toBe(identical[1].id);
    click('Переместить вопрос 2 вверх', 2);
    expect(saved()).toEqual(identical);
    expect(status).toHaveTextContent(/Вопрос 2 перемещён на позицию 1/);
    expect(status.textContent).not.toBe(first);
  });

  it('обновляет статус при каждом переносе второго варианта на первое место', () => {
    const { saved } = edit(identical);
    const status = question(1).getByRole('status');
    let previous: string | null = '';
    for (const index of [1, 0, 1]) {
      click('Переместить вариант 2 вверх');
      expect(choice(saved()[0]).options[0].id).toBe(identical[0].options[index].id);
      expect(status).toHaveTextContent(/Вариант 2 перемещён на позицию 1/);
      expect(status.textContent).not.toBe(previous);
      previous = status.textContent;
    }
    click('Переместить вариант 1 вверх');
    expect(status.textContent).toBe(previous);
    expect(question(2).getByRole('status')).toBeEmptyDOMElement();
  });
});

describe('Порядок', () => {
  it('открывает сохранённый порядок вопросов и вариантов для повторного редактирования', () => {
    const { saved, unmount } = edit();
    click('Переместить вопрос 2 вверх', 2);
    expect(screen.getByText('Вопрос 2 перемещён на позицию 1')).toHaveAttribute('role', 'status');
    expect(question(1).getByRole('button', { name: 'Переместить вопрос 1 вверх' })).toHaveFocus();
    click('Переместить вариант 1 вниз');
    const restored = JSON.parse(JSON.stringify(saved()));
    unmount();
    const reopened = edit(restored);
    expect(question(1).getByRole('combobox')).toHaveValue('MULTIPLE_CHOICE');
    expect(question(2).getByRole('combobox')).toHaveValue('SINGLE_CHOICE');
    expect(question(1).getByRole('textbox', { name: 'Вариант 1' })).toHaveValue('Пятница');
    fireEvent.change(question(1).getByRole('textbox', { name: 'Вариант 2' }), {
      target: { value: 'Вторник' },
    });
    expect(reopened.saved()).toEqual([
      { ...initial[1], options: [initial[1].options[1], { id: 21, text: 'Вторник' }] },
      initial[0],
    ]);
  });

  it('не выходит за границы списков', () => {
    const onChange = vi.fn();
    render(<QuestionEditor questions={initial} onChange={onChange} />);
    click('Переместить вопрос 1 вверх');
    click('Переместить вопрос 2 вниз', 2);
    click('Переместить вариант 1 вверх');
    click('Переместить вариант 2 вниз');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('перетаскивает вопрос вместе с вариантами, даже при сбросе на поле ответа', () => {
    const { saved } = edit();
    drag(
      screen.getByTitle('Перетащить вопрос 1'),
      question(2).getByRole('textbox', { name: 'Вариант 1' }),
    );
    expect(saved()).toEqual([initial[1], initial[0]]);
    drag(question(2).getByTitle('Перетащить вариант 2'), question(2).getByText('Вариант 1'));
    expect(choice(saved()[1]).options.map((option) => option.id)).toEqual([12, 11]);
    expect(initial[0].options.map((option) => option.id)).toEqual([11, 12]);
  });

  it('игнорирует перенос на себя, чужой вопрос и сброс после отмены', () => {
    const onChange = vi.fn();
    render(<QuestionEditor questions={initial} onChange={onChange} />);
    const from = question(1).getByTitle('Перетащить вариант 1');
    drag(from, from);
    drag(from, question(2).getByText('Вариант 2'));
    fireEvent.drop(question(1).getByText('Вариант 2'));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Свободный текст', () => {
  function changeType(type: EditorQuestion['type']) {
    fireEvent.change(question(1).getByRole('combobox', { name: 'Тип ответа' }), {
      target: { value: type },
    });
  }

  it('создаёт TEXT без вариантов и сохраняет проверку текста при редактировании', () => {
    const confirm = vi.spyOn(window, 'confirm');
    const { saved, form } = edit([]);
    fireEvent.click(screen.getByRole('button', { name: 'Добавить вопрос' }));
    const id = saved()[0].id;
    changeType('TEXT');
    expect(confirm).not.toHaveBeenCalled();
    expect(saved()[0]).toEqual({ id, type: 'TEXT', text: '', required: false });
    expect(question(1).queryByRole('button', { name: 'Добавить вариант' })).not.toBeInTheDocument();
    expect(question(1).getAllByRole('textbox')).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const text = question(1).getByRole('textbox', { name: 'Текст вопроса' });
    fireEvent.change(text, { target: { value: '  ' } });
    fireEvent.invalid(text);
    expect(text).toHaveAccessibleDescription('Введите текст вопроса.');
    fireEvent.change(text, { target: { value: '😀'.repeat(1001) } });
    expect(text).toHaveAccessibleDescription('Сократите текст до 1000 символов.');
    expect(form.checkValidity()).toBe(false);
    fireEvent.change(text, { target: { value: 'Почему?' } });
    expect(form.checkValidity()).toBe(true);
    expect(saved()[0]).toEqual({ id, type: 'TEXT', text: 'Почему?', required: false });
  });

  it.each(initial)(
    'сохраняет $type при отмене и удаляет варианты только после согласия',
    (item) => {
      const confirm = vi
        .spyOn(window, 'confirm')
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(true);
      const { saved } = edit([item]);
      changeType('TEXT');
      expect(question(1).getByRole('combobox')).toHaveValue(item.type);
      expect(saved()[0]).toEqual(item);
      expect(screen.getByDisplayValue(item.options[0].text)).toBeVisible();
      changeType('TEXT');
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(saved()[0]).toEqual({ id: item.id, text: item.text, type: 'TEXT', required: false });
      changeType(item.type);
      const restored = choice(saved()[0]);
      expect(restored.type).toBe(item.type);
      expect(restored.options.map((option) => option.text)).toEqual(['', '']);
      expect(restored.options[0].id).not.toBe(restored.options[1].id);
    },
  );

  it('открывает TEXT, не переносит скрытые варианты при перестановке и правке', () => {
    const data = JSON.parse(JSON.stringify([{ ...initial[0], type: 'TEXT' }, initial[1]]));
    const { saved } = edit(data);
    expect(question(1).getByRole('combobox')).toHaveValue('TEXT');
    expect(screen.queryByDisplayValue('Зима')).not.toBeInTheDocument();
    click('Переместить вопрос 1 вниз');
    expect(saved()[1]).not.toHaveProperty('options');
    fireEvent.change(question(2).getByRole('textbox'), { target: { value: 'Какой сезон?' } });
    expect(saved()).toEqual([
      initial[1],
      { id: 1, type: 'TEXT', text: 'Какой сезон?', required: false },
    ]);
    expect(data[0].options).toEqual(initial[0].options);
  });
});

describe('Настройка «Другое»', () => {
  const name = 'Разрешить свой ответ «Другое»';

  it.each(initial)('меняет только флаг у $type и сохраняет его при смене типа выбора', (item) => {
    const { saved, form } = edit([item]);
    const toggle = question(1).getByRole('checkbox', { name });
    expect(toggle).not.toBeChecked();
    fireEvent.click(screen.getByText(name));
    expect(saved()[0]).toEqual({ ...item, allowOther: true });
    const type = item.type === 'SINGLE_CHOICE' ? 'MULTIPLE_CHOICE' : 'SINGLE_CHOICE';
    fireEvent.change(question(1).getByRole('combobox'), { target: { value: type } });
    expect(toggle).toBeChecked();
    expect(saved()[0]).toEqual({ ...item, type, allowOther: true });
    fireEvent.click(toggle);
    expect(saved()[0]).toEqual({ ...item, type, allowOther: false });
    expect(form.checkValidity()).toBe(true);
  });

  it('сохраняет настройку при правке, перестановке вариантов и вопросов и отмене перехода к TEXT', () => {
    const enabled = { ...initial[0], allowOther: true };
    const { saved } = edit([enabled, initial[1]]);
    expect(question(1).getByRole('checkbox', { name })).toBeChecked();
    fireEvent.change(question(1).getByRole('textbox', { name: 'Текст вопроса' }), {
      target: { value: 'Сезон?' },
    });
    fireEvent.change(question(1).getByRole('textbox', { name: 'Вариант 1' }), {
      target: { value: 'Осень' },
    });
    click('Переместить вариант 1 вниз');
    click('Переместить вопрос 1 вниз');
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    fireEvent.change(question(2).getByRole('combobox'), { target: { value: 'TEXT' } });
    expect(question(1).getByRole('checkbox', { name })).not.toBeChecked();
    expect(question(2).getByRole('checkbox', { name })).toBeChecked();
    expect(saved()).toEqual([
      initial[1],
      {
        ...enabled,
        text: 'Сезон?',
        options: [enabled.options[1], { id: 11, text: 'Осень' }],
      },
    ]);
  });

  it('не заменяет обязательные варианты и требует подтверждения даже с пустыми полями', () => {
    const { saved, form } = edit([]);
    fireEvent.click(screen.getByRole('button', { name: 'Добавить вопрос' }));
    fireEvent.change(question(1).getByRole('textbox', { name: 'Текст вопроса' }), {
      target: { value: 'Где?' },
    });
    fireEvent.click(question(1).getByRole('checkbox', { name }));
    expect(form.checkValidity()).toBe(false);
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const select = question(1).getByRole('combobox');
    fireEvent.change(select, { target: { value: 'TEXT' } });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('«Другое»'));
    expect(question(1).getByRole('checkbox', { name })).toBeChecked();
    fireEvent.change(select, { target: { value: 'TEXT' } });
    expect(saved()[0]).not.toHaveProperty('allowOther');
    expect(saved()[0]).not.toHaveProperty('options');
    expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    expect(form.checkValidity()).toBe(true);
    fireEvent.change(select, { target: { value: 'MULTIPLE_CHOICE' } });
    expect(question(1).getByRole('checkbox', { name })).not.toBeChecked();
    expect(saved()[0].allowOther).toBe(false);
  });

  it('не переносит ошибочный флаг из входного TEXT без вариантов', () => {
    const data = JSON.parse('[{"id":7,"text":"Как?","type":"TEXT","allowOther":true}]');
    const { saved } = edit(data);
    expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Зачем?' } });
    expect(saved()).toEqual([{ id: 7, text: 'Зачем?', type: 'TEXT' }]);
    expect(data[0].allowOther).toBe(true);
  });
});

describe('Обязательность', () => {
  const name = 'Обязательный вопрос';

  it.each(initial)(
    'меняет только флаг у $type и сохраняет его при переходе к TEXT и обратно',
    (item) => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const { saved } = edit([item]);
      const toggle = question(1).getByRole('checkbox', { name });
      expect(toggle).not.toBeChecked();
      fireEvent.click(screen.getByText(name));
      expect(saved()[0]).toEqual({ ...item, required: true });
      fireEvent.change(question(1).getByRole('combobox'), { target: { value: 'TEXT' } });
      expect(saved()[0]).toEqual({ id: item.id, text: item.text, type: 'TEXT', required: true });
      expect(question(1).getByRole('checkbox', { name })).toBeChecked();
      fireEvent.change(question(1).getByRole('combobox'), { target: { value: item.type } });
      expect(saved()[0].required).toBe(true);
      fireEvent.click(question(1).getByRole('checkbox', { name }));
      expect(saved()[0].required).toBe(false);
    },
  );

  it('открывает сохранённый флаг и не даёт менять его в режиме только чтения', () => {
    const onChange = vi.fn();
    render(
      <QuestionEditor
        questions={[{ ...initial[0], required: true }]}
        onChange={onChange}
        disabled
      />,
    );
    const toggle = question(1).getByRole('checkbox', { name });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(onChange).not.toHaveBeenCalled();
  });
});
