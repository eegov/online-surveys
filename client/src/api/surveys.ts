import { exactId, isLongId } from './longId';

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

function isSurvey(value: unknown): value is SurveySummary {
  if (!value || typeof value !== 'object') return false;
  const { id, title, status, completedCount } = value as Partial<SurveySummary>;
  return (
    isLongId(id) &&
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
export async function fetchSurveys(
  signal: AbortSignal,
  userId: string | number,
): Promise<SurveySummary[] | null> {
  if (!isLongId(userId)) throw new Error('Не удалось проверить автора.');
  const response = await fetch('/api/surveys', {
    signal,
    cache: 'no-store',
    headers: { 'X-Expected-User-Id': String(userId) },
  });
  if (response.status === 401 || response.status === 409) return null;
  if (response.status !== 200) throw new Error('Не удалось загрузить опросы.');

  const rows: unknown = JSON.parse(await response.text(), exactId);
  if (!Array.isArray(rows) || !rows.every(isSurvey))
    throw new Error('Некорректный список опросов.');
  const ids = new Set(rows.map((row) => String(row.id)));
  if (ids.size !== rows.length) throw new Error('Повторяющийся идентификатор опроса.');
  return rows;
}
