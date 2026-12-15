import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AccessModeField, type AccessMode } from './AccessModeField';

function options() {
  const group = within(screen.getByRole('group', { name: 'Режим доступа' }));
  return {
    open: group.getByRole('radio', { name: 'Открытый' }),
    authenticated: group.getByRole('radio', { name: 'Только для авторизованных' }),
  };
}

function Form() {
  const [mode, setMode] = useState<AccessMode>('OPEN');
  return (
    <form aria-label="Опрос">
      <AccessModeField value={mode} onChange={setMode} />
    </form>
  );
}

describe('режим доступа', () => {
  it('по умолчанию открыт и объясняет надёжность обоих вариантов', () => {
    const onChange = vi.fn();
    render(<AccessModeField onChange={onChange} />);
    const { open, authenticated } = options();
    expect(open).toBeChecked();
    expect(authenticated).not.toBeChecked();
    expect(open).toHaveAccessibleDescription(/без входа.*метке браузера.*может не сработать/);
    expect(authenticated).toHaveAccessibleDescription(/нужно войти.*по аккаунту/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('передаёт в форму только выбранное значение и переключается по подписи', () => {
    render(<Form />);
    const form = screen.getByRole<HTMLFormElement>('form', { name: 'Опрос' });
    const { open, authenticated } = options();
    fireEvent.click(screen.getByText('Только для авторизованных'));
    expect(authenticated).toBeChecked();
    expect(open).not.toBeChecked();
    expect(new FormData(form).getAll('accessMode')).toEqual(['AUTHENTICATED']);
    fireEvent.click(screen.getByText('Открытый'));
    expect(open).toBeChecked();
    expect(authenticated).not.toBeChecked();
    expect(new FormData(form).getAll('accessMode')).toEqual(['OPEN']);
  });

  it('показывает переданное значение и восстанавливает его без лишнего вызова onChange', () => {
    const onChange = vi.fn();
    const { rerender } = render(<AccessModeField value="AUTHENTICATED" onChange={onChange} />);
    const { open, authenticated } = options();
    expect(authenticated).toBeChecked();
    fireEvent.click(open);
    expect(onChange).toHaveBeenCalledWith('OPEN');
    expect(authenticated).toBeChecked();
    rerender(<AccessModeField value="OPEN" onChange={onChange} />);
    expect(open).toBeChecked();
    rerender(<AccessModeField value="AUTHENTICATED" onChange={onChange} />);
    expect(authenticated).toBeChecked();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('на время сохранения блокирует выбор и сохраняет текущее состояние', () => {
    const onChange = vi.fn();
    render(<AccessModeField value="AUTHENTICATED" onChange={onChange} disabled />);
    const { open, authenticated } = options();
    expect(open).toBeDisabled();
    expect(authenticated).toBeDisabled();
    fireEvent.click(screen.getByText('Открытый'));
    expect(onChange).not.toHaveBeenCalled();
    expect(authenticated).toBeChecked();
  });
});
