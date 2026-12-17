import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { SurveyList, type SurveySummary } from './SurveyList';

const surveys: readonly SurveySummary[] = [
  { id: 1, title: 'Выбор темы', status: 'DRAFT', completedCount: 0 },
  { id: 2, title: 'Расписание занятий', status: 'PUBLISHED', completedCount: 12 },
  { id: 3, title: 'Итоги семестра', status: 'CLOSED', completedCount: 8 },
];

function selectStatus(status: SurveySummary['status'] | '') {
  fireEvent.change(screen.getByRole('combobox', { name: 'Состояние опроса' }), {
    target: { value: status },
  });
}

describe('список опросов автора', () => {
  it('показывает названия, состояния и число завершённых прохождений из входных данных', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    render(<SurveyList surveys={surveys} />, { wrapper: MemoryRouter });
    const table = screen.getByRole('table', { name: 'Опросы автора' });
    expect(
      within(table).getByRole('columnheader', { name: 'Завершённые прохождения' }),
    ).toBeVisible();
    expect(within(table).getByRole('columnheader', { name: 'Действия' })).toBeVisible();
    expect(within(table).getAllByRole('rowheader')).toHaveLength(3);
    for (const [index, status] of ['Черновик', 'Опубликован', 'Закрыт'].entries()) {
      const survey = surveys[index];
      const row = within(table).getByRole('row', {
        name: `${survey.title} ${status} ${survey.completedCount} Результаты опроса «${survey.title}»`,
      });
      expect(within(row).getByRole('rowheader')).toHaveTextContent(survey.title);
      const [, count, actions] = within(row).getAllByRole('cell');
      expect(count).toHaveAccessibleName(String(survey.completedCount));
      expect(within(actions).getByRole('link')).toHaveAttribute(
        'href',
        '/surveys/' + survey.id + '/results',
      );
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(surveys)('отбирает состояние $status и возвращает все опросы', (survey) => {
    render(<SurveyList surveys={surveys} />, { wrapper: MemoryRouter });
    selectStatus(survey.status);
    expect(screen.getByRole('rowheader')).toHaveTextContent(survey.title);
    expect(screen.getByRole('status')).toHaveTextContent('Показано 1 из 3');
    selectStatus('');
    expect(screen.getAllByRole('rowheader')).toHaveLength(3);
  });

  it('отличает отсутствие опросов от пустого результата фильтра', () => {
    const { rerender } = render(<SurveyList surveys={[]} />, { wrapper: MemoryRouter });
    expect(screen.getByRole('status')).toHaveTextContent('У вас пока нет опросов');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    rerender(<SurveyList surveys={[surveys[0]]} />);
    selectStatus('CLOSED');
    expect(screen.getByRole('status')).toHaveTextContent('Нет опросов с таким состоянием');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    selectStatus('');
    expect(screen.getByRole('rowheader')).toHaveTextContent('Выбор темы');
  });

  it('обновляет отфильтрованный список при изменении и удалении опросов', () => {
    const { rerender } = render(<SurveyList surveys={surveys} />, { wrapper: MemoryRouter });
    selectStatus('PUBLISHED');
    rerender(
      <SurveyList surveys={[{ ...surveys[1], title: 'Новое расписание', completedCount: 13 }]} />,
    );
    expect(
      screen.getByRole('row', {
        name: 'Новое расписание Опубликован 13 Результаты опроса «Новое расписание»',
      }),
    ).toBeVisible();
    rerender(<SurveyList surveys={[]} />);
    expect(screen.queryByText('Новое расписание')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('У вас пока нет опросов');
    rerender(<SurveyList surveys={[surveys[0]]} />);
    expect(screen.getByRole('rowheader')).toHaveTextContent('Выбор темы');
  });

  it('оставляет оба опроса с одинаковыми названиями', () => {
    render(<SurveyList surveys={[surveys[0], { ...surveys[1], title: surveys[0].title }]} />, {
      wrapper: MemoryRouter,
    });
    expect(screen.getAllByRole('rowheader', { name: 'Выбор темы' })).toHaveLength(2);
  });
});
