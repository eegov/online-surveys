import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import App from '../App';
import { SurveyAvailability, type SurveyDenial } from './SurveyAvailability';

function LoginScenario() {
  const { pathname } = useLocation();
  return pathname === '/login' ? <App /> : <SurveyAvailability reason="loginRequired" />;
}

function survey(reason: SurveyDenial | null) {
  return (
    <MemoryRouter>
      <SurveyAvailability reason={reason}>
        <form>
          <label>
            Что вам понравилось?
            <textarea />
          </label>
          <button>Отправить ответы</button>
        </form>
      </SurveyAvailability>
    </MemoryRouter>
  );
}

describe('доступность опроса', () => {
  it.each([
    ['unpublished', 'Опрос ещё не опубликован'],
    ['closed', 'Приём ответов закрыт'],
    ['limitReached', 'Лимит прохождений исчерпан'],
    ['loginRequired', 'Чтобы пройти опрос, войдите в аккаунт'],
  ] as const)('при отказе %s убирает форму и введённый ответ из DOM', (reason, message) => {
    const request = vi.spyOn(globalThis, 'fetch');
    const { rerender, container } = render(survey(null));
    const input = screen.getByRole('textbox', { name: 'Что вам понравилось?' });
    fireEvent.change(input, { target: { value: 'Мой ответ' } });

    rerender(survey(reason));
    expect(screen.getByRole('heading', { name: message })).toHaveFocus();
    expect(container.querySelector('form, textarea, input, button')).toBeNull();
    expect(container).not.toHaveTextContent('Что вам понравилось?');
    expect(container.innerHTML).not.toContain('Мой ответ');
    expect(input).not.toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toHaveLength(reason === 'loginRequired' ? 1 : 0);
    expect(request).not.toHaveBeenCalled();

    rerender(survey(null));
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('при смене причины отзыва доступа убирает ссылку и переводит фокус на новое сообщение', () => {
    const { rerender } = render(survey('loginRequired'));
    screen.getByRole('link', { name: 'Войти' }).focus();
    rerender(survey('closed'));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Приём ответов закрыт' })).toHaveFocus();
  });

  it('открывает существующую форму входа по ссылке для гостя', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 401 }));
    render(
      <MemoryRouter>
        <LoginScenario />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'Войти' });
    expect(link).toHaveAttribute('href', '/login');
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeVisible();
    expect(screen.getByLabelText('Электронная почта')).toBeVisible();
    expect(screen.getByLabelText('Пароль')).toBeVisible();
  });
});
