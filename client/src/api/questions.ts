import type { AnswerOption, ChoiceQuestion } from '../components/QuestionEditor';

export type QuestionType = 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE';

export interface ServerOption {
  id: number;
  text: string;
}

export interface ServerQuestion {
  id: number;
  type: QuestionType;
  text: string;
  options: ServerOption[];
}

export class QuestionApiError extends Error {
  readonly expired: boolean;
  readonly partial: boolean;

  constructor(message: string, options?: { expired?: boolean; partial?: boolean }) {
    super(message);
    this.expired = options?.expired ?? false;
    this.partial = options?.partial ?? false;
  }
}

export function isQuestionSessionExpired(error: unknown): boolean {
  return error instanceof QuestionApiError && error.expired;
}

export function questionMessage(error: unknown, fallback: string): string {
  return error instanceof QuestionApiError ? error.message : fallback;
}

const statusFallbacks: Record<number, string> = {
  400: 'Проверьте текст вопросов, вариантов и их порядок.',
  403: 'Нет доступа или сессия устарела. Обновите страницу.',
  404: 'Опрос или вопрос не найден.',
  409: 'Изменять вопросы и варианты можно только у черновика.',
};

function validSurveyId(id: string): boolean {
  return /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

function isJavaWhitespace(character: string): boolean {
  const code = character.charCodeAt(0);
  if ((code >= 9 && code <= 13) || (code >= 28 && code <= 31)) return true;
  return /\p{Z}/u.test(character) && !'\u00a0\u2007\u202f'.includes(character);
}

function stripJava(value: string): string {
  const chars = [...value];
  let start = 0;
  let end = chars.length;
  while (start < end && isJavaWhitespace(chars[start])) start++;
  while (end > start && isJavaWhitespace(chars[end - 1])) end--;
  return chars.slice(start, end).join('');
}

function parseOption(raw: unknown): ServerOption {
  if (!raw || typeof raw !== 'object') throw new QuestionApiError('Некорректный вариант ответа.');
  const { id, text } = raw as Record<string, unknown>;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || typeof text !== 'string') {
    throw new QuestionApiError('Некорректный вариант ответа.');
  }
  return { id, text };
}

function parseQuestion(raw: unknown): ServerQuestion {
  if (!raw || typeof raw !== 'object') throw new QuestionApiError('Некорректный ответ сервера.');
  const { id, type, text, options } = raw as Record<string, unknown>;
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    (type !== 'SINGLE_CHOICE' && type !== 'MULTIPLE_CHOICE') ||
    typeof text !== 'string' ||
    !Array.isArray(options)
  ) {
    throw new QuestionApiError('Некорректный ответ сервера.');
  }
  return { id, type, text, options: options.map(parseOption) };
}

function parseQuestionList(raw: unknown): ServerQuestion[] {
  if (!Array.isArray(raw)) throw new QuestionApiError('Некорректный список вопросов.');
  return raw.map(parseQuestion);
}

async function readError(response: Response): Promise<QuestionApiError> {
  if (response.status === 401) {
    return new QuestionApiError('Сессия истекла. Войдите снова.', { expired: true });
  }
  const fallback = statusFallbacks[response.status];
  if (fallback) {
    const body = await response.json().catch(() => null);
    if (typeof body?.code === 'string' && typeof body.message === 'string' && body.message.trim()) {
      return new QuestionApiError(body.message);
    }
    return new QuestionApiError(fallback);
  }
  return new QuestionApiError('Сервер не смог выполнить запрос. Попробуйте ещё раз.');
}

async function fetchCsrfToken(signal: AbortSignal): Promise<string> {
  const response = await fetch('/api/auth/csrf', { cache: 'no-store', signal });
  if (response.status === 401) {
    throw new QuestionApiError('Сессия истекла. Войдите снова.', { expired: true });
  }
  if (response.status !== 204) throw await readError(response);
  const prefix = 'XSRF-TOKEN=';
  const raw = document.cookie
    .split('; ')
    .find((cookie) => cookie.startsWith(prefix))
    ?.slice(prefix.length);
  if (!raw) throw new QuestionApiError('Разрешите cookie в браузере и попробуйте ещё раз.');
  return decodeURIComponent(raw);
}

async function sendJson(
  url: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  token: string,
  expectedStatus: number,
  signal: AbortSignal,
  body?: unknown,
): Promise<Response> {
  const response = await fetch(url, {
    method,
    headers: {
      'X-XSRF-TOKEN': token,
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  if (response.status !== expectedStatus) throw await readError(response);
  return response;
}

export async function loadQuestions(
  surveyId: string,
  signal: AbortSignal,
): Promise<ServerQuestion[]> {
  if (!validSurveyId(surveyId)) throw new QuestionApiError('Опрос не найден.');
  const response = await fetch(`/api/surveys/${surveyId}/questions`, { signal, cache: 'no-store' });
  if (response.status !== 200) throw await readError(response);
  return parseQuestionList(await response.json().catch(() => null));
}

function cloneChoice(question: ChoiceQuestion): ChoiceQuestion {
  return {
    id: question.id,
    type: question.type,
    text: question.text,
    options: question.options.map((option): AnswerOption => ({ id: option.id, text: option.text })),
  };
}

function cloneServer(question: ServerQuestion): ServerQuestion {
  return {
    id: question.id,
    type: question.type,
    text: question.text,
    options: question.options.map((option) => ({ id: option.id, text: option.text })),
  };
}

function sameIdOrder(
  left: readonly { id: number | string }[],
  right: readonly { id: number | string }[],
): boolean {
  return left.length === right.length && left.every((item, index) => item.id === right[index].id);
}

function optionChanged(option: AnswerOption, base: ServerQuestion): boolean {
  if (typeof option.id !== 'number') return true;
  const saved = base.options.find((item) => item.id === option.id);
  return !saved || stripJava(option.text) !== saved.text;
}

function questionDiffers(question: ChoiceQuestion, base: ServerQuestion): boolean {
  if (question.type !== base.type || stripJava(question.text) !== base.text) return true;
  if (!sameIdOrder(question.options, base.options)) return true;
  return question.options.some((option) => optionChanged(option, base));
}

function hasAnyChanges(
  desired: readonly ChoiceQuestion[],
  baseline: readonly ServerQuestion[],
): boolean {
  if (!sameIdOrder(desired, baseline)) return true;
  return desired.some((question, index) => questionDiffers(question, baseline[index]));
}

interface SyncContext {
  surveyId: string;
  token: string;
  signal: AbortSignal;
  questions: ChoiceQuestion[];
  baseline: ServerQuestion[];
  appliedSteps: number;
  checkpoint: () => void;
}

function replaceBaselineQuestion(baseline: ServerQuestion[], saved: ServerQuestion) {
  const index = baseline.findIndex((item) => item.id === saved.id);
  if (index >= 0) baseline[index] = saved;
}

async function addNewOptions(
  ctx: SyncContext,
  qIndex: number,
  qUrl: string,
  base: ServerQuestion,
): Promise<ServerQuestion> {
  const question = ctx.questions[qIndex];
  let currentBase = base;
  for (let i = 0; i < question.options.length; i++) {
    const option = question.options[i];
    if (typeof option.id !== 'string') continue;
    const known = new Set(currentBase.options.map((item) => item.id));
    const res = await sendJson(`${qUrl}/options`, 'POST', ctx.token, 201, ctx.signal, {
      text: option.text,
    });
    const saved = parseQuestion(await res.json().catch(() => null));
    const created = saved.options.find((item) => !known.has(item.id)) ?? saved.options.at(-1);
    if (!created) throw new QuestionApiError('Некорректный ответ сервера.');
    const nextOptions = question.options.with(i, { ...option, id: created.id });
    ctx.questions[qIndex] = { ...question, options: nextOptions };
    question.options = nextOptions;
    currentBase = saved;
    replaceBaselineQuestion(ctx.baseline, saved);
    ctx.checkpoint();
  }
  return currentBase;
}

async function updateChangedOptions(
  ctx: SyncContext,
  question: ChoiceQuestion,
  qUrl: string,
  base: ServerQuestion,
): Promise<ServerQuestion> {
  let currentBase = base;
  for (const option of question.options) {
    const savedOption = currentBase.options.find((item) => item.id === option.id);
    if (!savedOption || stripJava(option.text) === savedOption.text) continue;
    const res = await sendJson(
      `${qUrl}/options/${option.id}`,
      'PATCH',
      ctx.token,
      200,
      ctx.signal,
      { text: option.text },
    );
    currentBase = parseQuestion(await res.json().catch(() => null));
    replaceBaselineQuestion(ctx.baseline, currentBase);
    ctx.checkpoint();
  }
  return currentBase;
}

async function deleteRemovedOptions(
  ctx: SyncContext,
  question: ChoiceQuestion,
  qUrl: string,
  base: ServerQuestion,
): Promise<ServerQuestion> {
  let currentBase = base;
  const keptIds = new Set(question.options.map((option) => option.id));
  for (const savedOption of [...currentBase.options]) {
    if (keptIds.has(savedOption.id)) continue;
    const res = await sendJson(
      `${qUrl}/options/${savedOption.id}`,
      'DELETE',
      ctx.token,
      200,
      ctx.signal,
    );
    currentBase = parseQuestion(await res.json().catch(() => null));
    replaceBaselineQuestion(ctx.baseline, currentBase);
    ctx.checkpoint();
  }
  return currentBase;
}

async function syncQuestionOptions(ctx: SyncContext, qIndex: number, base: ServerQuestion) {
  const qUrl = `/api/surveys/${ctx.surveyId}/questions/${base.id}`;
  let currentBase = await addNewOptions(ctx, qIndex, qUrl, base);
  const question = ctx.questions[qIndex];
  currentBase = await updateChangedOptions(ctx, question, qUrl, currentBase);
  currentBase = await deleteRemovedOptions(ctx, question, qUrl, currentBase);

  if (!sameIdOrder(question.options, currentBase.options)) {
    const ids = question.options.map((option) => option.id as number);
    const res = await sendJson(`${qUrl}/options/order`, 'PUT', ctx.token, 200, ctx.signal, { ids });
    currentBase = parseQuestion(await res.json().catch(() => null));
    replaceBaselineQuestion(ctx.baseline, currentBase);
    ctx.checkpoint();
  }
}

async function syncExistingQuestions(ctx: SyncContext) {
  for (let i = 0; i < ctx.questions.length; i++) {
    const question = ctx.questions[i];
    if (typeof question.id !== 'number') continue;
    let base = ctx.baseline.find((item) => item.id === question.id);
    if (!base) throw new QuestionApiError('Список вопросов устарел. Обновите страницу.');

    if (question.type !== base.type || stripJava(question.text) !== base.text) {
      const res = await sendJson(
        `/api/surveys/${ctx.surveyId}/questions/${base.id}`,
        'PATCH',
        ctx.token,
        200,
        ctx.signal,
        { type: question.type, text: question.text },
      );
      base = parseQuestion(await res.json().catch(() => null));
      replaceBaselineQuestion(ctx.baseline, base);
      ctx.checkpoint();
    }
    await syncQuestionOptions(ctx, i, base);
  }
}

async function createNewQuestions(ctx: SyncContext) {
  const baseUrl = `/api/surveys/${ctx.surveyId}/questions`;
  for (let i = 0; i < ctx.questions.length; i++) {
    const question = ctx.questions[i];
    if (typeof question.id !== 'string') continue;
    const res = await sendJson(baseUrl, 'POST', ctx.token, 201, ctx.signal, {
      type: question.type,
      text: question.text,
      options: question.options.map((option) => option.text),
    });
    const saved = parseQuestion(await res.json().catch(() => null));
    if (saved.options.length !== question.options.length) {
      throw new QuestionApiError('Некорректный ответ сервера.');
    }
    ctx.questions[i] = {
      ...question,
      id: saved.id,
      options: question.options.map((option, idx) => ({ ...option, id: saved.options[idx].id })),
    };
    ctx.baseline.push(saved);
    ctx.checkpoint();
  }
}

async function deleteRemovedQuestions(ctx: SyncContext) {
  const keptIds = new Set(ctx.questions.map((question) => question.id));
  for (const saved of [...ctx.baseline]) {
    if (keptIds.has(saved.id)) continue;
    await sendJson(
      `/api/surveys/${ctx.surveyId}/questions/${saved.id}`,
      'DELETE',
      ctx.token,
      204,
      ctx.signal,
    );
    ctx.baseline = ctx.baseline.filter((item) => item.id !== saved.id);
    ctx.checkpoint();
  }
}

export async function syncSurveyQuestions(
  surveyId: string,
  desired: readonly ChoiceQuestion[],
  initialBaseline: readonly ServerQuestion[],
  onCheckpoint: (nextQuestions: ChoiceQuestion[], nextBaseline: ServerQuestion[]) => void,
  signal: AbortSignal,
): Promise<{ questions: ServerQuestion[]; changed: boolean }> {
  if (!validSurveyId(surveyId)) throw new QuestionApiError('Опрос не найден.');
  if (!hasAnyChanges(desired, initialBaseline)) {
    return { questions: initialBaseline.map(cloneServer), changed: false };
  }

  const token = await fetchCsrfToken(signal);
  signal.throwIfAborted();
  const ctx: SyncContext = {
    surveyId,
    token,
    signal,
    questions: desired.map(cloneChoice),
    baseline: initialBaseline.map(cloneServer),
    appliedSteps: 0,
    checkpoint() {
      ctx.appliedSteps++;
      onCheckpoint(ctx.questions.map(cloneChoice), ctx.baseline.map(cloneServer));
    },
  };

  try {
    await syncExistingQuestions(ctx);
    await createNewQuestions(ctx);
    await deleteRemovedQuestions(ctx);
    if (!sameIdOrder(ctx.questions, ctx.baseline)) {
      const ids = ctx.questions.map((question) => question.id as number);
      const res = await sendJson(
        `/api/surveys/${surveyId}/questions/order`,
        'PUT',
        ctx.token,
        200,
        signal,
        { ids },
      );
      ctx.baseline = parseQuestionList(await res.json().catch(() => null));
      ctx.checkpoint();
    }
    return { questions: ctx.baseline.map(cloneServer), changed: ctx.appliedSteps > 0 };
  } catch (error: unknown) {
    if (ctx.appliedSteps > 0 && !isQuestionSessionExpired(error) && !signal.aborted) {
      const detail = questionMessage(error, 'Не удалось связаться с сервером.');
      throw new QuestionApiError(
        `Не удалось сохранить все изменения: ${detail} Уже сохранённые шаги учтены, повторите сохранение.`,
        { partial: true },
      );
    }
    throw error;
  }
}
