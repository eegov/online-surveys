import type { ResponseAnswer, ResponseSurvey, ResponseQuestion } from '../components/response';
import { csrfToken } from './auth';

const denials = {
  unpublished: 404,
  closed: 409,
  loginRequired: 403,
  limitReached: 409,
  FORM_EXPIRED: 410,
};

export type Refusal = keyof typeof denials | 'forbidden';

interface Attempt {
  test?: boolean;
  key: string;
  form: ResponseSurvey;
}

async function post(
  publicId: string,
  signal: AbortSignal,
  submission?: { key: string; answers: ResponseAnswer[] },
) {
  const token = await csrfToken(signal);
  const path = '/api/public/surveys/' + encodeURIComponent(publicId);
  const response = await fetch(submission ? path + '/submissions' : path, {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers: {
      'X-XSRF-TOKEN': token,
      ...(submission && { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(submission),
  });
  const body = await response.json().catch(() => null);
  if (response.status === 200) return { body };
  const reason = Object.keys(denials).find(
    (code) => code === body?.code && denials[code as keyof typeof denials] === response.status,
  ) as keyof typeof denials | undefined;
  if (reason) return { reason };
  if (
    response.status >= 400 &&
    response.status < 500 &&
    response.status !== 429 &&
    response.status !== 408
  )
    return { reason: 'forbidden' as const };
  throw new Error('Запрос не подтверждён');
}

function validQuestion(q: ResponseQuestion) {
  if (!Number.isSafeInteger(q?.id) || typeof q.text !== 'string' || typeof q.required !== 'boolean')
    return false;
  if (q.type === 'TEXT') return true;
  return (
    ['SINGLE_CHOICE', 'MULTIPLE_CHOICE'].includes(q.type) &&
    typeof q.allowOther === 'boolean' &&
    Array.isArray(q.options) &&
    q.options.every((option) => Number.isSafeInteger(option?.id) && typeof option.text === 'string')
  );
}

function validForm(form: ResponseSurvey) {
  return (
    Number.isSafeInteger(form?.id) &&
    typeof form.title === 'string' &&
    (form.description === null ||
      form.description === undefined ||
      typeof form.description === 'string') &&
    Array.isArray(form.questions) &&
    form.questions.every(validQuestion)
  );
}

export async function openSurvey(
  publicId: string,
  signal: AbortSignal,
): Promise<Attempt | Refusal> {
  const { reason, body } = await post(publicId, signal);
  if (reason) return reason;
  const attempt: Attempt = body;
  if (typeof attempt?.key !== 'string' || !attempt.key.trim() || !validForm(attempt.form))
    throw new Error('Неверная форма');
  return attempt;
}

export async function submitSurvey(
  publicId: string,
  signal: AbortSignal,
  key: string,
  answers: ResponseAnswer[],
) {
  const { reason, body } = await post(publicId, signal, { key, answers });
  if (!reason && body?.accepted !== true) throw new Error('Нет подтверждения');
  return reason;
}
