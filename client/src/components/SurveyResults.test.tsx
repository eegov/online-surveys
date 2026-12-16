import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SurveyResults, type SurveyResultsData, type SurveyResultsProps } from './SurveyResults';

const results: SurveyResultsData = {
  title: 'Книжная полка',
  completedCount: 3,
  reach: {
    uniqueRespondents: 2,
    averagePerRespondent: 1.5,
    repeatPercentage: 33.33,
    respondentsEstimated: true,
  },
  questions: [
    {
      id: 15,
      text: 'Что читаете?',
      type: 'MULTIPLE_CHOICE',
      percentageBase: 'ANSWERS',
      distribution: [
        { kind: 'OPTION', optionId: 1, text: 'Повести', count: 2, percentage: 50 },
        { kind: 'OPTION', optionId: 2, text: 'Романы', count: 1, percentage: 25 },
        { kind: 'OTHER', optionId: null, text: 'Другое', count: 1, percentage: 25 },
      ],
      otherAnswers: ['Стихи'],
    },
    {
      id: 9,
      text: 'Сколько раз в неделю?',
      type: 'SINGLE_CHOICE',
      percentageBase: 'SUBMISSIONS',
      distribution: [
        { kind: 'OPTION', optionId: 3, text: 'Один', count: 1, percentage: 33.34 },
        { kind: 'OPTION', optionId: 4, text: 'Два', count: 1, percentage: 33.33 },
        { kind: 'OPTION', optionId: 5, text: 'Три', count: 1, percentage: 33.33 },
        { kind: 'OPTION', optionId: 6, text: 'Больше трёх', count: 0, percentage: 0 },
      ],
    },
    {
      id: 3,
      text: 'Какую книгу посоветуете?',
      type: 'TEXT',
      answers: ['Метель', 'Метель', '<em>Дубровский</em>'],
    },
  ],
};

function ready(data: SurveyResultsData = results) {
  return render(<SurveyResults status="ready" data={data} />);
}

function reach() {
  return screen.getByRole('region', { name: 'Показатели охвата' });
}

it('сворачивает длинные ответы, сохраняя исходный текст', () => {
  const long = 'а'.repeat(5000);
  ready({ ...results, questions: [{ type: 'TEXT', id: 1, text: 'Тема', answers: [long] }] });
  const summary = screen.getByText('Показать полностью');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  expect(screen.getByText(long)).toBeInTheDocument();
});

describe('Показатели охвата', () => {
  const sample = {
    ...results,
    completedCount: 11,
    reach: {
      uniqueRespondents: 7,
      averagePerRespondent: 1.57,
      repeatPercentage: 36.36,
      respondentsEstimated: true,
    },
  };

  it('показывает четыре показателя и пояснение для открытого опроса', () => {
    ready(sample);
    expect(reach()).toHaveTextContent('Завершённых прохождений: 11');
    expect(reach()).toHaveTextContent('Уникальных респондентов: 7');
    expect(reach()).toHaveTextContent('Среднее число прохождений на одного респондента: 1,57');
    expect(reach()).toHaveTextContent('Доля повторных прохождений: 36,36 %');
    expect(reach()).toHaveTextContent('оценка сверху');
  });

  it('для опроса со входом показывает показатели без пояснения об оценке', () => {
    ready({ ...sample, reach: { ...sample.reach, respondentsEstimated: false } });
    expect(reach()).toHaveTextContent('Уникальных респондентов: 7');
    expect(reach()).not.toHaveTextContent('оценка сверху');
  });

  it('без значения среднего и доли показывает прочерк, а не NaN', () => {
    ready({
      ...sample,
      reach: { ...sample.reach, averagePerRespondent: null, repeatPercentage: null },
    });
    expect(reach()).toHaveTextContent('на одного респондента: —');
    expect(reach()).toHaveTextContent('Доля повторных прохождений: — %');
    expect(reach()).not.toHaveTextContent('NaN');
  });

  it('без прохождений не показывает блок охвата', () => {
    ready({
      ...results,
      completedCount: 0,
      reach: {
        uniqueRespondents: 0,
        averagePerRespondent: null,
        repeatPercentage: null,
        respondentsEstimated: true,
      },
    });
    expect(screen.queryByRole('region', { name: 'Показатели охвата' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('NaN');
  });
});

describe('Распределения и ответы', () => {
  it('показывает завершённые прохождения и вопросы в исходном порядке', () => {
    ready();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(results.title);
    expect(reach()).toHaveTextContent('Завершённых прохождений: 3');
    expect(screen.getAllByRole('heading', { level: 2 }).map((title) => title.textContent)).toEqual([
      '1. Что читаете?',
      '2. Сколько раз в неделю?',
      '3. Какую книгу посоветуете?',
    ]);
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual([
      'Повести',
      'Романы',
      'Другое',
      'Один',
      'Два',
      'Три',
      'Больше трёх',
    ]);
  });

  it('показывает переданные проценты без пересчёта по числу прохождений', () => {
    const { container } = ready();
    expect(screen.getByText('Доля от числа ответов')).toBeInTheDocument();
    expect(screen.getByText('Доля от числа прохождений')).toBeInTheDocument();
    const rows = screen.getAllByRole('definition');
    expect(rows[0]).toHaveTextContent('2 ответа');
    expect(rows[0]).toHaveTextContent('50 %');
    expect(rows[3]).toHaveTextContent('1 ответ');
    expect(rows[3]).toHaveTextContent('33,34 %');
    expect(rows[6]).toHaveTextContent('0 ответов');
    expect(rows[6]).toHaveTextContent('0 %');
    const bars = container.querySelectorAll<HTMLElement>('dd[aria-hidden="true"] > div');
    expect(Array.from(bars, (bar) => bar.style.width)).toEqual([
      '50%',
      '25%',
      '25%',
      '33.34%',
      '33.33%',
      '33.33%',
      '0%',
    ]);
  });

  it('отделяет пояснения к «Другому», сохраняет повторы и выводит разметку как текст', () => {
    const { container } = ready();
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Ответы в поле «Другое»');
    const [other, free] = screen.getAllByRole('list');
    expect(within(other).getByRole('listitem')).toHaveTextContent('Стихи');
    expect(
      within(free)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Метель', 'Метель', '<em>Дубровский</em>']);
    expect(container.querySelector('em')).toBeNull();
  });
});

describe('Пропуски', () => {
  it.each([
    [1, '1 пропуск'],
    [2, '2 пропуска'],
    [5, '5 пропусков'],
    [11, '11 пропусков'],
    [21, '21 пропуск'],
  ] as const)('различает пропуск и вариант «Без ответа» при количестве %s', (count, label) => {
    const { container } = ready({
      title: 'Встреча',
      completedCount: count + 2,
      reach: results.reach,
      questions: [
        {
          id: 8,
          text: 'Когда вам удобно?',
          type: 'SINGLE_CHOICE',
          percentageBase: 'SUBMISSIONS',
          distribution: [
            { kind: 'OPTION', optionId: 7, text: 'Без ответа', count: 1, percentage: 33.34 },
            { kind: 'OTHER', optionId: null, text: 'Другое', count: 1, percentage: 33.33 },
            {
              kind: 'SKIPPED',
              optionId: null,
              text: 'Без ответа (пропуск)',
              count,
              percentage: 33.33,
            },
          ],
        },
      ],
    });
    const [option, other, skipped] = screen.getAllByRole('definition');
    expect(option).toHaveTextContent('1 ответ');
    expect(other).toHaveTextContent('1 ответ');
    expect(within(skipped).getByText(label)).toBeInTheDocument();
    expect(skipped).toHaveTextContent('33,33 %');
    const bars = container.querySelectorAll<HTMLElement>('dd[aria-hidden="true"] > div');
    expect(bars[2].style.width).toBe('33.33%');
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual([
      'Без ответа',
      'Другое',
      'Без ответа (пропуск)',
    ]);
  });
});
describe('Смена опроса', () => {
  it('при замене данных целиком обновляет диаграмму и убирает старые ответы', () => {
    const { rerender } = ready();
    rerender(
      <SurveyResults
        status="ready"
        data={{
          title: 'Другой опрос',
          completedCount: 1,
          reach: {
            uniqueRespondents: 1,
            averagePerRespondent: 1,
            repeatPercentage: 0,
            respondentsEstimated: false,
          },
          questions: [
            {
              id: 15,
              type: 'SINGLE_CHOICE',
              text: 'Придёте?',
              percentageBase: 'SUBMISSIONS',
              distribution: [
                { kind: 'OPTION', optionId: 7, text: 'Да', count: 1, percentage: 100 },
              ],
            },
          ],
        }}
      />,
    );
    expect(reach()).toHaveTextContent('Завершённых прохождений: 1');
    expect(reach()).not.toHaveTextContent('оценка сверху');
    expect(screen.getByRole('term')).toHaveTextContent('Да');
    expect(screen.getByRole('definition')).toHaveTextContent('100 %');
    expect(screen.queryByText('Повести')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });
});

describe('Пустые данные и доступ', () => {
  it('при отсутствии прохождений скрывает все ответы и диаграммы', () => {
    ready({ ...results, completedCount: 0 });
    expect(screen.getByRole('status')).toHaveTextContent('Этот опрос пока никто не прошёл');
    expect(screen.queryByRole('term')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('различает пропуск вопроса и отсутствие прохождений', () => {
    ready({
      ...results,
      completedCount: 12,
      questions: [
        { id: 1, type: 'TEXT', text: 'Комментарий', answers: [] },
        {
          id: 2,
          type: 'MULTIPLE_CHOICE',
          text: 'Варианты',
          percentageBase: 'ANSWERS',
          distribution: [],
        },
      ],
    });
    expect(reach()).toHaveTextContent('Завершённых прохождений: 12');
    expect(screen.getAllByText('На этот вопрос пока нет ответов.')).toHaveLength(2);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('показывает свободные ответы даже при отсутствии строк распределения', () => {
    ready({
      ...results,
      questions: [
        {
          id: 1,
          type: 'SINGLE_CHOICE',
          text: 'Где?',
          percentageBase: 'ANSWERS',
          distribution: [],
          otherAnswers: ['Дома'],
        },
      ],
    });
    expect(screen.getByRole('listitem')).toHaveTextContent('Дома');
    expect(screen.queryByText(/пока нет ответов/)).not.toBeInTheDocument();
  });

  const states: SurveyResultsProps[] = [
    { status: 'loading' },
    { status: 'error', onRetry: vi.fn() },
    { status: 'forbidden' },
  ];
  it.each(states)('при переходе в $status не оставляет данные в DOM', (props) => {
    const { rerender, container } = ready();
    rerender(<SurveyResults {...props} />);
    expect(container.innerHTML).not.toMatch(
      /Книжная полка|Метель|Стихи|Повести|читаете|прохо[жд]|%/,
    );
    expect(container.querySelector('dl,ul,h1,h2')).toBeNull();
  });

  it('не предоставляет повтор при отказе доступа', () => {
    render(<SurveyResults status="forbidden" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Нет доступа к результатам опроса');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('сообщает об ожидании, при ошибке предлагает повтор через обработчик', () => {
    const retry = vi.fn();
    const { rerender } = render(<SurveyResults status="loading" />);
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем результаты');
    rerender(<SurveyResults status="error" onRetry={retry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось загрузить результаты');
    expect(retry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Попробовать ещё раз' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
