import type { SurveyResultsData } from '../components/SurveyResults';
import { currentUser, type User } from './auth';
import { readJson, responseError } from './errors';
import { isLongId, exactId } from './longId';

type Question = SurveyResultsData['questions'][number];
type Choice = Exclude<Question, { type: 'TEXT' }>;
type Row = Choice['distribution'][number];

function count(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function strings(values: unknown) {
  return Array.isArray(values) && values.every((value) => typeof value === 'string');
}

function validKind(row: Row) {
  if (row.kind === 'OPTION') return isLongId(row.optionId);
  return (row.kind === 'OTHER' || row.kind === 'SKIPPED') && row.optionId === null;
}

function validRow(row: Row) {
  return (
    typeof row?.text === 'string' &&
    count(row.count) &&
    Number.isFinite(row.percentage) &&
    row.percentage >= 0 &&
    row.percentage <= 100 &&
    validKind(row)
  );
}

function validChoice(question: Choice) {
  const single = question.type === 'SINGLE_CHOICE';
  return (
    (single || question.type === 'MULTIPLE_CHOICE') &&
    question.percentageBase === (single ? 'SUBMISSIONS' : 'ANSWERS') &&
    Array.isArray(question.distribution) &&
    question.distribution.every(validRow) &&
    strings(question.otherAnswers)
  );
}

function validQuestion(question: Question) {
  if (!isLongId(question?.id) || typeof question.text !== 'string') return false;
  return question.type === 'TEXT' ? strings(question.answers) : validChoice(question);
}

type Reach = SurveyResultsData['reach'];

// Среднее не меньше 1 и не больше числа прохождений, доля повторных от 0 до 100: сервер округляет её до 100.00.
function validAverages(
  { averagePerRespondent: average, repeatPercentage: repeats }: Reach,
  completed: number,
) {
  return (
    typeof average === 'number' &&
    average >= 1 &&
    average <= completed &&
    typeof repeats === 'number' &&
    repeats >= 0 &&
    repeats <= 100
  );
}

function validReach(completed: number, reach: Reach) {
  if (typeof reach?.respondentsEstimated !== 'boolean' || !count(reach.uniqueRespondents))
    return false;
  const respondents = reach.uniqueRespondents;
  if (completed === 0)
    return (
      respondents === 0 && reach.averagePerRespondent === null && reach.repeatPercentage === null
    );
  return respondents >= 1 && respondents <= completed && validAverages(reach, completed);
}

function readResults(data: SurveyResultsData): SurveyResultsData {
  if (
    typeof data?.title !== 'string' ||
    !data.title.trim() ||
    !count(data.completedCount) ||
    !validReach(data.completedCount, data.reach) ||
    !Array.isArray(data.questions) ||
    !data.questions.every(validQuestion) ||
    new Set(data.questions.map((q) => String(q.id))).size !== data.questions.length
  )
    throw new Error('Некорректные результаты');
  return data;
}

async function checkFailure(response: Response) {
  if (response.status === 401) return 'expired' as const;
  if (response.status === 409 && (await readJson(response))?.code === 'SESSION_CHANGED')
    return 'changed' as const;
  if ([403, 404].includes(response.status)) return 'forbidden' as const;
  throw await responseError(response);
}

export async function fetchResults(id: string, userId: User['id'], signal: AbortSignal) {
  if (!isLongId(id)) return 'forbidden';
  if (!isLongId(userId)) throw new Error('Некорректный идентификатор пользователя');
  const response = await fetch('/api/surveys/' + id + '/results', {
    signal,
    cache: 'no-store',
    headers: { 'X-Expected-User-Id': String(userId) },
  });
  if (response.status !== 200) return checkFailure(response);
  const data = readResults(
    JSON.parse(await response.text(), (key, value, context?: { source?: string }) =>
      exactId(key === 'optionId' ? 'id' : key, value, context),
    ),
  );
  signal.throwIfAborted();
  // Ответ результатов не содержит автора. Проверяем сессию до показа данных.
  const current = await currentUser(signal);
  return current && isLongId(current.id) && String(current.id) === String(userId)
    ? data
    : 'expired';
}
