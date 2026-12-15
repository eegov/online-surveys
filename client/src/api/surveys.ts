export const statusNames = {
  DRAFT: 'Черновик',
  PUBLISHED: 'Опубликован',
  CLOSED: 'Закрыт',
};

export interface SurveySummary {
  id: number | string;
  title: string;
  status: keyof typeof statusNames;
  completedCount: number;
}

function isId(id: unknown) {
  return typeof id === 'string'
    ? /^[1-9]\d*$/.test(id)
    : typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
}

function isSurvey(value: unknown): value is SurveySummary {
  if (!value || typeof value !== 'object') return false;
  const { id, title, status, completedCount } = value as Partial<SurveySummary>;
  return (
    isId(id) &&
    typeof title === 'string' &&
    title.trim().length > 0 &&
    typeof status === 'string' &&
    Object.hasOwn(statusNames, status) &&
    typeof completedCount === 'number' &&
    Number.isSafeInteger(completedCount) &&
    completedCount >= 0
  );
}

/** null означает, что нужно перепроверить сессию, а пустой массив — что у автора нет опросов. */
export async function fetchSurveys(signal: AbortSignal): Promise<SurveySummary[] | null> {
  const response = await fetch('/api/surveys', { signal, cache: 'no-store' });
  if (response.status === 401) return null;
  if (response.status !== 200) throw new Error('Не удалось загрузить опросы.');

  const rows: unknown = await response.json();
  if (!Array.isArray(rows) || !rows.every(isSurvey))
    throw new Error('Некорректный список опросов.');
  const ids = new Set(rows.map((row) => String(row.id)));
  if (ids.size !== rows.length) throw new Error('Повторяющийся идентификатор опроса.');
  return rows;
}
