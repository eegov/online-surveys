import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { QuestionEditor, type ChoiceQuestion } from './QuestionEditor';

const initial: ChoiceQuestion[] = [
  {
    id: 1,
    type: 'SINGLE_CHOICE',
    text: 'Время года?',
    options: [
      { id: 11, text: 'Зима' },
      { id: 12, text: 'Лето' },
    ],
  },
  {
    id: 2,
    type: 'MULTIPLE_CHOICE',
    text: 'Дни недели?',
    options: [
      { id: 21, text: 'Среда' },
      { id: 22, text: 'Пятница' },
    ],
  },
];

function edit(data = initial) {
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
    expect(name === 'Вариант 1' ? saved()[0].options[0].text : saved()[0].text).toBe(spaces);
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
    const first = saved()[0];
    expect(first.type).toBe('SINGLE_CHOICE');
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
      expect(saved()[0].options[0].id).toBe(identical[0].options[index].id);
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
    expect(saved()[1].options.map((option) => option.id)).toEqual([12, 11]);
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
