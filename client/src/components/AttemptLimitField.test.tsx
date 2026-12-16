import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type SubmitEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AttemptLimitField } from './AttemptLimitField';
import { attemptLimitChoice, readAttemptLimit } from './attemptLimit';

function Form({ save }: { save: (limit: number | null) => void }) {
  const [choice, setChoice] = useState(attemptLimitChoice(null));
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const limit = readAttemptLimit(choice);
    if (limit !== undefined) save(limit);
  }

  return (
    <form onSubmit={submit}>
      <AttemptLimitField value={choice} onChange={setChoice} />
      <button>Сохранить</button>
    </form>
  );
}

function select(name: string) {
  fireEvent.click(screen.getByRole('radio', { name }));
}

function typeCount(value: string) {
  const input = screen.getByRole('textbox', { name: 'Число прохождений' });
  fireEvent.change(input, { target: { value } });
  return input;
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
}

describe('число прохождений', () => {
  it('восстанавливает все три значения из формы автора без вызова onChange', () => {
    const onChange = vi.fn();
    const field = (limit: number | null) => (
      <AttemptLimitField value={attemptLimitChoice(limit)} onChange={onChange} />
    );
    const { rerender } = render(field(null));
    const group = within(screen.getByRole('group', { name: 'Сколько раз можно пройти' }));
    expect(group.getByRole('radio', { name: 'Без ограничения' })).toBeChecked();
    rerender(field(1));
    expect(group.getByRole('radio', { name: 'Один раз' })).toBeChecked();
    rerender(field(8));
    expect(group.getByRole('radio', { name: 'N раз' })).toBeChecked();
    expect(group.getByRole('textbox')).toHaveValue('8');
    rerender(field(12));
    expect(group.getByRole('textbox')).toHaveValue('12');
    rerender(field(null));
    expect(group.queryByRole('textbox')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('даёт очистить и заново ввести число, не отправляет прежний лимит при смене режима', () => {
    const save = vi.fn();
    render(<Form save={save} />);
    select('N раз');
    typeCount('12');
    submit();
    expect(typeCount('')).toHaveValue('');
    submit();
    expect(save).toHaveBeenCalledTimes(1);
    expect(typeCount('2147483647')).toBeValid();
    submit();
    select('Один раз');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    submit();
    select('N раз');
    expect(screen.getByRole('textbox')).toHaveValue('');
    typeCount('0');
    select('Без ограничения');
    submit();
    expect(save.mock.calls).toEqual([[12], [2147483647], [1], [null]]);
  });

  it('блокирует варианты и поле числа при сохранении', () => {
    const onChange = vi.fn();
    render(<AttemptLimitField value={attemptLimitChoice(5)} onChange={onChange} disabled />);
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
    expect(screen.getByRole('textbox')).toBeDisabled();
    fireEvent.click(screen.getByText('Один раз'));
    expect(onChange).not.toHaveBeenCalled();
  });
});

it.each([
  '',
  ' ',
  '0',
  '-1',
  '+2',
  '1.5',
  '2,5',
  '3.0',
  '1e3',
  '0x10',
  '2147483648',
  '9'.repeat(100),
])('не пропускает недопустимое значение «%s»', (text) => {
  const save = vi.fn();
  render(<Form save={save} />);
  select('N раз');
  expect(screen.queryByRole('alert')).toBeNull();
  const input = typeCount(text);
  if (!text) fireEvent.blur(input);
  expect(input).toBeInvalid();
  expect(input).toHaveAccessibleDescription(/Введите целое число/);
  expect(screen.getByRole('alert')).toHaveTextContent('от 1 до 2 147 483 647');
  expect(readAttemptLimit({ mode: 'custom', text })).toBeUndefined();
  submit();
  expect(save).not.toHaveBeenCalled();
});
