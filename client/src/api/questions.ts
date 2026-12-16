import type { AnswerOption } from '../components/QuestionEditor';

export type QuestionType = 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'TEXT';

export interface EditableQuestion {
  id: number | string;
  type: QuestionType;
  text: string;
  allowOther: boolean;
  required: boolean;
  options: readonly AnswerOption[];
}

export interface ServerOption {
  id: number;
  text: string;
}

export interface ServerQuestion {
  id: number;
  type: QuestionType;
  text: string;
  options: ServerOption[];
  allowOther: boolean;
  required: boolean;
}

export interface QuestionEditorStatus {
  dirty: boolean;
  saving: boolean;
  hasError: boolean;
}

export class QuestionApiError extends Error {
  readonly expired: boolean;
  readonly conflict: boolean;
  readonly uncertain: boolean;
  readonly partial: boolean;

  constructor(
    message: string,
    options?: { expired?: boolean; conflict?: boolean; uncertain?: boolean; partial?: boolean },
  ) {
    super(message);
    this.expired = options?.expired ?? false;
    this.conflict = options?.conflict ?? false;
    this.uncertain = options?.uncertain ?? false;
    this.partial = options?.partial ?? false;
  }
}

export function isQuestionSessionExpired(error: unknown): boolean {
  return error instanceof QuestionApiError && error.expired;
}

export function isQuestionConflict(error: unknown): boolean {
  return error instanceof QuestionApiError && error.conflict;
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

const CONFLICT_DRIFT_MESSAGE =
  'Вопросы уже изменены в другой вкладке. Ваши правки сохранены на экране; загрузите актуальный список с сервера.';
const CONFLICT_UNCERTAIN_POST_MESSAGE =
  'Ответ сервера потерян, но список на сервере изменился. Чтобы не создать дубль и не перезаписать чужие правки, загрузите актуальный список с сервера; ваш ввод сохранён.';
const CONFLICT_UNCERTAIN_LATE_POST_MESSAGE =
  'Ответ сервера при создании потерян. Запись ещё может зафиксироваться на сервере, поэтому повторная отправка заблокирована; загрузите актуальный список с сервера, ваш ввод сохранён.';
const CONFLICT_CHECK_FAILED_MESSAGE =
  'Ответ сервера потерян, не удалось проверить актуальное состояние. Загрузите список с сервера перед повтором; ваш ввод сохранён.';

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

function isSafePositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parseOption(raw: unknown): ServerOption {
  if (!raw || typeof raw !== 'object') throw new QuestionApiError('Некорректный вариант ответа.');
  const { id, text } = raw as Record<string, unknown>;
  if (!isSafePositiveId(id) || typeof text !== 'string') {
    throw new QuestionApiError('Некорректный вариант ответа.');
  }
  return { id, text };
}

function isQuestionType(type: unknown): type is QuestionType {
  return type === 'SINGLE_CHOICE' || type === 'MULTIPLE_CHOICE' || type === 'TEXT';
}

function parseOptions(type: QuestionType, allowOther: boolean, options: unknown) {
  if (!Array.isArray(options) || (type === 'TEXT' && (allowOther || options.length !== 0)))
    throw new QuestionApiError('Некорректные варианты ответа.');
  return options.map(parseOption);
}

function parseQuestion(raw: unknown): ServerQuestion {
  if (!raw || typeof raw !== 'object') throw new QuestionApiError('Некорректный ответ сервера.');
  const {
    id,
    type,
    text,
    options,
    allowOther = false,
    required = false,
  } = raw as Record<string, unknown>;
  if (
    !isSafePositiveId(id) ||
    !isQuestionType(type) ||
    typeof allowOther !== 'boolean' ||
    typeof required !== 'boolean' ||
    typeof text !== 'string'
  ) {
    throw new QuestionApiError('Некорректный ответ сервера.');
  }
  return { id, type, text, allowOther, required, options: parseOptions(type, allowOther, options) };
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
  return new QuestionApiError('Сервер не смог выполнить запрос. Попробуйте ещё раз.', {
    uncertain: response.status >= 500,
  });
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
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        'X-XSRF-TOKEN': token,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    throw new QuestionApiError('Ответ сервера потерян.', { uncertain: true });
  }
  if (response.status !== expectedStatus) throw await readError(response);
  return response;
}

async function sendAndParse<T>(
  url: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  token: string,
  expectedStatus: number,
  signal: AbortSignal,
  parse: (raw: unknown) => T,
  body?: unknown,
): Promise<T> {
  const response = await sendJson(url, method, token, expectedStatus, signal, body);
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error: unknown) {
    if (signal.aborted) throw error;
    throw new QuestionApiError('Ответ сервера потерян.', { uncertain: true });
  }
  return parse(raw);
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

function cloneChoice(question: EditableQuestion): EditableQuestion {
  return {
    id: question.id,
    allowOther: question.allowOther,
    required: question.required,
    type: question.type,
    text: question.text,
    options: question.options.map((option): AnswerOption => ({ id: option.id, text: option.text })),
  };
}

function cloneServer(question: ServerQuestion): ServerQuestion {
  return {
    id: question.id,
    allowOther: question.allowOther,
    required: question.required,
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

function sameServerQuestion(left: ServerQuestion, right: ServerQuestion): boolean {
  if (
    left.id !== right.id ||
    left.type !== right.type ||
    left.allowOther !== right.allowOther ||
    left.required !== right.required ||
    left.text !== right.text
  )
    return false;
  if (left.options.length !== right.options.length) return false;
  return left.options.every(
    (opt, idx) => opt.id === right.options[idx].id && opt.text === right.options[idx].text,
  );
}

function sameServerState(
  left: readonly ServerQuestion[],
  right: readonly ServerQuestion[],
): boolean {
  return (
    left.length === right.length && left.every((item, idx) => sameServerQuestion(item, right[idx]))
  );
}

function optionChanged(option: AnswerOption, base: ServerQuestion): boolean {
  if (typeof option.id !== 'number') return true;
  const saved = base.options.find((item) => item.id === option.id);
  return !saved || stripJava(option.text) !== saved.text;
}

function metadataChanged(question: EditableQuestion, base: ServerQuestion) {
  return (
    question.type !== base.type ||
    question.allowOther !== base.allowOther ||
    question.required !== base.required ||
    stripJava(question.text) !== base.text
  );
}

function questionDiffers(question: EditableQuestion, base: ServerQuestion): boolean {
  if (metadataChanged(question, base)) return true;
  if (!sameIdOrder(question.options, base.options)) return true;
  return question.options.some((option) => optionChanged(option, base));
}

export function hasQuestionChanges(
  desired: readonly EditableQuestion[],
  baseline: readonly ServerQuestion[],
): boolean {
  if (!sameIdOrder(desired, baseline)) return true;
  return desired.some((question, index) => questionDiffers(question, baseline[index]));
}

interface SyncContext {
  surveyId: string;
  token: string;
  signal: AbortSignal;
  questions: EditableQuestion[];
  baseline: ServerQuestion[];
  explicitDeletedQuestions: Set<number>;
  explicitDeletedOptions: Map<number, Set<number>>;
  explicitEditedOptions: Map<number, Set<number>>;
  explicitReorderedOptionQuestions: Set<number>;
  explicitReorderedQuestions: boolean;
  appliedSteps: number;
  checkpoint: () => void;
}

function isOrderChangedFromBase(
  desired: readonly { id: number | string }[],
  base: readonly { id: number }[],
): boolean {
  const desiredIds = new Set(desired.map((item) => item.id));
  const keptBaseIds = base.filter((item) => desiredIds.has(item.id)).map((item) => item.id);
  let seenNew = false;
  let keptIndex = 0;
  for (const item of desired) {
    if (typeof item.id === 'string') {
      seenNew = true;
      continue;
    }
    if (seenNew || item.id !== keptBaseIds[keptIndex]) return true;
    keptIndex++;
  }
  return false;
}

function buildAuthorIntents(
  desired: readonly EditableQuestion[],
  initialBaseline: readonly ServerQuestion[],
) {
  const desiredQIds = new Set(desired.map((q) => q.id));
  const explicitDeletedQuestions = new Set<number>();
  const explicitDeletedOptions = new Map<number, Set<number>>();
  const explicitEditedOptions = new Map<number, Set<number>>();
  const explicitReorderedOptionQuestions = new Set<number>();

  for (const baseQ of initialBaseline) {
    if (!desiredQIds.has(baseQ.id)) {
      explicitDeletedQuestions.add(baseQ.id);
      continue;
    }
    const desiredQ = desired.find((q) => q.id === baseQ.id);
    const desiredOpts = desiredQ?.options ?? [];
    const desiredOptIds = new Set(desiredOpts.map((opt) => opt.id));
    explicitDeletedOptions.set(
      baseQ.id,
      new Set(baseQ.options.filter((opt) => !desiredOptIds.has(opt.id)).map((opt) => opt.id)),
    );
    const baseOptById = new Map(baseQ.options.map((opt) => [opt.id, opt.text]));
    const edited = new Set<number>();
    for (const opt of desiredOpts) {
      if (typeof opt.id === 'number' && baseOptById.get(opt.id) !== stripJava(opt.text)) {
        edited.add(opt.id);
      }
    }
    explicitEditedOptions.set(baseQ.id, edited);
    if (isOrderChangedFromBase(desiredOpts, baseQ.options)) {
      explicitReorderedOptionQuestions.add(baseQ.id);
    }
  }

  return {
    explicitDeletedQuestions,
    explicitDeletedOptions,
    explicitEditedOptions,
    explicitReorderedOptionQuestions,
    explicitReorderedQuestions: isOrderChangedFromBase(desired, initialBaseline),
  };
}

function mapQuestionInList(
  list: readonly ServerQuestion[],
  questionId: number,
  mapper: (question: ServerQuestion) => ServerQuestion,
): ServerQuestion[] {
  return list.map((question) => (question.id === questionId ? mapper(question) : question));
}

function reorderByIds<T extends { id: number }>(
  list: readonly T[],
  ids: readonly number[],
): T[] | null {
  const byId = new Map(list.map((item) => [item.id, item]));
  if (byId.size !== ids.length) return null;
  const reordered: T[] = [];
  for (const id of ids) {
    const found = byId.get(id);
    if (!found) return null;
    reordered.push(found);
  }
  return reordered;
}

function replaceBaselineQuestion(baseline: ServerQuestion[], saved: ServerQuestion) {
  const index = baseline.findIndex((item) => item.id === saved.id);
  if (index >= 0) baseline[index] = saved;
}

function assertExpectedQuestion(expected: ServerQuestion, actual: ServerQuestion) {
  if (!sameServerQuestion(expected, actual)) {
    throw new QuestionApiError(CONFLICT_DRIFT_MESSAGE, { conflict: true });
  }
}

function assertAddedSingleOption(currentBase: ServerQuestion, saved: ServerQuestion): ServerOption {
  const known = new Set(currentBase.options.map((item) => item.id));
  const added = saved.options.filter((item) => !known.has(item.id));
  const kept = saved.options.filter((item) => known.has(item.id));
  const sameExisting =
    saved.id === currentBase.id &&
    saved.type === currentBase.type &&
    saved.allowOther === currentBase.allowOther &&
    saved.required === currentBase.required &&
    saved.text === currentBase.text &&
    kept.length === currentBase.options.length &&
    kept.every(
      (opt, idx) =>
        opt.id === currentBase.options[idx].id && opt.text === currentBase.options[idx].text,
    );
  if (!sameExisting || added.length !== 1 || saved.options.length !== known.size + 1) {
    throw new QuestionApiError(CONFLICT_DRIFT_MESSAGE, { conflict: true });
  }
  return added[0];
}

async function handleUncertainPost(ctx: SyncContext, error: unknown): Promise<never> {
  if (!(error instanceof QuestionApiError) || !error.uncertain || ctx.signal.aborted) {
    throw error;
  }
  const serverNow = await fetchServerOrConflict(ctx);
  if (!sameServerState(serverNow, ctx.baseline)) {
    throw new QuestionApiError(CONFLICT_UNCERTAIN_POST_MESSAGE, { conflict: true });
  }
  throw new QuestionApiError(CONFLICT_UNCERTAIN_LATE_POST_MESSAGE, { conflict: true });
}

async function fetchServerOrConflict(ctx: SyncContext): Promise<ServerQuestion[]> {
  try {
    return await loadQuestions(ctx.surveyId, ctx.signal);
  } catch (reloadError: unknown) {
    if (ctx.signal.aborted || isQuestionSessionExpired(reloadError)) throw reloadError;
    throw new QuestionApiError(CONFLICT_CHECK_FAILED_MESSAGE, { conflict: true });
  }
}

async function handleUncertainMutation(
  ctx: SyncContext,
  error: unknown,
  checkApplied: (serverNow: ServerQuestion[]) => ServerQuestion[] | null,
): Promise<ServerQuestion[]> {
  if (!(error instanceof QuestionApiError) || !error.uncertain || ctx.signal.aborted) {
    throw error;
  }
  const serverNow = await fetchServerOrConflict(ctx);
  const resolved = checkApplied(serverNow);
  if (resolved) {
    ctx.baseline = resolved;
    ctx.checkpoint();
    return resolved;
  }
  if (!sameServerState(serverNow, ctx.baseline)) {
    throw new QuestionApiError(CONFLICT_UNCERTAIN_POST_MESSAGE, { conflict: true });
  }
  throw error;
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
    let saved: ServerQuestion;
    try {
      saved = await sendAndParse(
        `${qUrl}/options`,
        'POST',
        ctx.token,
        201,
        ctx.signal,
        parseQuestion,
        { text: option.text },
      );
    } catch (error: unknown) {
      await handleUncertainPost(ctx, error);
      throw error;
    }
    const created = assertAddedSingleOption(currentBase, saved);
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
  question: EditableQuestion,
  qUrl: string,
  base: ServerQuestion,
): Promise<ServerQuestion> {
  let currentBase = base;
  const editedIds = ctx.explicitEditedOptions.get(base.id);
  for (const option of question.options) {
    if (typeof option.id !== 'number' || !editedIds?.has(option.id)) continue;
    const savedOption = currentBase.options.find((item) => item.id === option.id);
    if (!savedOption || stripJava(option.text) === savedOption.text) continue;
    const expectedQuestion: ServerQuestion = {
      ...currentBase,
      options: currentBase.options.map((o) =>
        o.id === option.id ? { ...o, text: stripJava(option.text) } : o,
      ),
    };
    try {
      currentBase = await sendAndParse(
        `${qUrl}/options/${option.id}`,
        'PATCH',
        ctx.token,
        200,
        ctx.signal,
        parseQuestion,
        { text: option.text },
      );
      assertExpectedQuestion(expectedQuestion, currentBase);
      replaceBaselineQuestion(ctx.baseline, currentBase);
      ctx.checkpoint();
    } catch (error: unknown) {
      const expected = mapQuestionInList(ctx.baseline, currentBase.id, () => expectedQuestion);
      await handleUncertainMutation(ctx, error, (serverNow) =>
        sameServerState(serverNow, expected) ? serverNow : null,
      );
      currentBase = ctx.baseline.find((q) => q.id === currentBase.id) ?? currentBase;
    }
  }
  return currentBase;
}

async function deleteRemovedOptions(
  ctx: SyncContext,
  qUrl: string,
  base: ServerQuestion,
): Promise<ServerQuestion> {
  let currentBase = base;
  const toDelete = ctx.explicitDeletedOptions.get(base.id) ?? new Set<number>();
  for (const optionId of toDelete) {
    if (!currentBase.options.some((item) => item.id === optionId)) continue;
    const expectedQuestion: ServerQuestion = {
      ...currentBase,
      options: currentBase.options.filter((item) => item.id !== optionId),
    };
    try {
      currentBase = await sendAndParse(
        `${qUrl}/options/${optionId}`,
        'DELETE',
        ctx.token,
        200,
        ctx.signal,
        parseQuestion,
      );
      assertExpectedQuestion(expectedQuestion, currentBase);
      replaceBaselineQuestion(ctx.baseline, currentBase);
      ctx.checkpoint();
    } catch (error: unknown) {
      const expected = mapQuestionInList(ctx.baseline, currentBase.id, () => expectedQuestion);
      await handleUncertainMutation(ctx, error, (serverNow) =>
        sameServerState(serverNow, expected) ? serverNow : null,
      );
      currentBase = ctx.baseline.find((q) => q.id === currentBase.id) ?? currentBase;
    }
  }
  return currentBase;
}

async function reorderQuestionOptions(
  ctx: SyncContext,
  question: EditableQuestion,
  qUrl: string,
  base: ServerQuestion,
) {
  if (
    !ctx.explicitReorderedOptionQuestions.has(base.id) ||
    sameIdOrder(question.options, base.options)
  ) {
    return;
  }
  const ids = question.options.map((option) => option.id as number);
  const reorderedOptions = reorderByIds(base.options, ids);
  const expectedQuestion = reorderedOptions ? { ...base, options: reorderedOptions } : null;
  try {
    const saved = await sendAndParse(
      `${qUrl}/options/order`,
      'PUT',
      ctx.token,
      200,
      ctx.signal,
      parseQuestion,
      { ids },
    );
    if (!expectedQuestion) throw new QuestionApiError(CONFLICT_DRIFT_MESSAGE, { conflict: true });
    assertExpectedQuestion(expectedQuestion, saved);
    replaceBaselineQuestion(ctx.baseline, saved);
    ctx.checkpoint();
  } catch (error: unknown) {
    const expected = expectedQuestion
      ? mapQuestionInList(ctx.baseline, base.id, () => expectedQuestion)
      : null;
    await handleUncertainMutation(ctx, error, (serverNow) =>
      expected && sameServerState(serverNow, expected) ? serverNow : null,
    );
  }
}

async function syncQuestionOptions(ctx: SyncContext, qIndex: number, base: ServerQuestion) {
  const qUrl = `/api/surveys/${ctx.surveyId}/questions/${base.id}`;
  let currentBase = await addNewOptions(ctx, qIndex, qUrl, base);
  const question = ctx.questions[qIndex];
  currentBase = await updateChangedOptions(ctx, question, qUrl, currentBase);
  currentBase = await deleteRemovedOptions(ctx, qUrl, currentBase);
  await reorderQuestionOptions(ctx, question, qUrl, currentBase);
}

async function convertTextQuestion(ctx: SyncContext, index: number, base: ServerQuestion) {
  const question = ctx.questions[index];
  const options = question.options.map((option) => option.text);
  const matches = (saved: ServerQuestion) =>
    !metadataChanged(question, saved) &&
    saved.id === base.id &&
    saved.options.length === options.length &&
    saved.options.every((option, i) => option.text === stripJava(options[i]));
  try {
    const saved = await sendAndParse(
      `/api/surveys/${ctx.surveyId}/questions/${base.id}`,
      'PATCH',
      ctx.token,
      200,
      ctx.signal,
      parseQuestion,
      {
        type: question.type,
        text: question.text,
        allowOther: question.allowOther,
        required: question.required,
        options,
      },
    );
    if (!matches(saved)) throw new QuestionApiError(CONFLICT_DRIFT_MESSAGE, { conflict: true });
    replaceBaselineQuestion(ctx.baseline, saved);
    ctx.questions[index] = cloneChoice(saved);
    ctx.checkpoint();
  } catch (error: unknown) {
    await handleUncertainMutation(ctx, error, (rows) => {
      const converted = rows.find((row) => row.id === base.id);
      if (!converted || !matches(converted)) return null;
      const expected = mapQuestionInList(ctx.baseline, base.id, () => converted);
      if (!sameServerState(rows, expected)) return null;
      ctx.questions[index] = cloneChoice(converted);
      return rows;
    });
  }
}

async function syncExistingQuestions(ctx: SyncContext) {
  for (let i = 0; i < ctx.questions.length; i++) {
    const question = ctx.questions[i];
    if (typeof question.id !== 'number') continue;
    let base = ctx.baseline.find((item) => item.id === question.id);
    if (!base) throw new QuestionApiError(CONFLICT_DRIFT_MESSAGE, { conflict: true });

    if ((question.type === 'TEXT') !== (base.type === 'TEXT')) {
      await convertTextQuestion(ctx, i, base);
      continue;
    }
    if (metadataChanged(question, base)) {
      const expectedQuestion: ServerQuestion = {
        ...base,
        allowOther: question.allowOther,
        required: question.required,
        type: question.type,
        text: stripJava(question.text),
      };
      try {
        base = await sendAndParse(
          `/api/surveys/${ctx.surveyId}/questions/${base.id}`,
          'PATCH',
          ctx.token,
          200,
          ctx.signal,
          parseQuestion,
          {
            type: question.type,
            text: question.text,
            allowOther: question.allowOther !== base.allowOther ? question.allowOther : undefined,
            required: question.required !== base.required ? question.required : undefined,
          },
        );
        assertExpectedQuestion(expectedQuestion, base);
        replaceBaselineQuestion(ctx.baseline, base);
        ctx.checkpoint();
      } catch (error: unknown) {
        const expected = mapQuestionInList(ctx.baseline, base.id, () => expectedQuestion);
        await handleUncertainMutation(ctx, error, (serverNow) =>
          sameServerState(serverNow, expected) ? serverNow : null,
        );
        base = ctx.baseline.find((q) => q.id === question.id) ?? base;
      }
    }
    await syncQuestionOptions(ctx, i, base);
  }
}

async function createNewQuestions(ctx: SyncContext) {
  const baseUrl = `/api/surveys/${ctx.surveyId}/questions`;
  for (let i = 0; i < ctx.questions.length; i++) {
    const question = ctx.questions[i];
    if (typeof question.id !== 'string') continue;
    let saved: ServerQuestion;
    try {
      saved = await sendAndParse(baseUrl, 'POST', ctx.token, 201, ctx.signal, parseQuestion, {
        type: question.type,
        text: question.text,
        allowOther: question.allowOther || undefined,
        required: question.required || undefined,
        options: question.options.map((option) => option.text),
      });
    } catch (error: unknown) {
      await handleUncertainPost(ctx, error);
      throw error;
    }
    if (
      saved.options.length !== question.options.length ||
      saved.allowOther !== question.allowOther ||
      saved.required !== question.required ||
      saved.type !== question.type
    ) {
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
  for (const questionId of ctx.explicitDeletedQuestions) {
    if (!ctx.baseline.some((item) => item.id === questionId)) continue;
    try {
      await sendJson(
        `/api/surveys/${ctx.surveyId}/questions/${questionId}`,
        'DELETE',
        ctx.token,
        204,
        ctx.signal,
      );
      ctx.baseline = ctx.baseline.filter((item) => item.id !== questionId);
      ctx.checkpoint();
    } catch (error: unknown) {
      const expected = ctx.baseline.filter((item) => item.id !== questionId);
      await handleUncertainMutation(ctx, error, (serverNow) =>
        sameServerState(serverNow, expected) ? serverNow : null,
      );
    }
  }
}

async function reorderSurveyQuestions(ctx: SyncContext) {
  if (!ctx.explicitReorderedQuestions || sameIdOrder(ctx.questions, ctx.baseline)) return;
  const ids = ctx.questions.map((question) => question.id as number);
  const expected = reorderByIds(ctx.baseline, ids);
  try {
    const saved = await sendAndParse(
      `/api/surveys/${ctx.surveyId}/questions/order`,
      'PUT',
      ctx.token,
      200,
      ctx.signal,
      parseQuestionList,
      { ids },
    );
    if (!expected || !sameServerState(expected, saved)) {
      throw new QuestionApiError(CONFLICT_DRIFT_MESSAGE, { conflict: true });
    }
    ctx.baseline = saved;
    ctx.checkpoint();
  } catch (error: unknown) {
    await handleUncertainMutation(ctx, error, (serverNow) =>
      expected && sameServerState(serverNow, expected) ? serverNow : null,
    );
  }
}

export async function syncSurveyQuestions(
  surveyId: string,
  desired: readonly EditableQuestion[],
  initialBaseline: readonly ServerQuestion[],
  onCheckpoint: (nextQuestions: EditableQuestion[], nextBaseline: ServerQuestion[]) => void,
  signal: AbortSignal,
): Promise<{ questions: ServerQuestion[]; changed: boolean }> {
  if (!validSurveyId(surveyId)) throw new QuestionApiError('Опрос не найден.');
  if (!hasQuestionChanges(desired, initialBaseline)) {
    return { questions: initialBaseline.map(cloneServer), changed: false };
  }

  const token = await fetchCsrfToken(signal);
  signal.throwIfAborted();
  const serverBefore = await loadQuestions(surveyId, signal);
  signal.throwIfAborted();
  if (!sameServerState(serverBefore, initialBaseline)) {
    throw new QuestionApiError(CONFLICT_DRIFT_MESSAGE, { conflict: true });
  }

  const intents = buildAuthorIntents(desired, initialBaseline);
  const ctx: SyncContext = {
    surveyId,
    token,
    signal,
    questions: desired.map(cloneChoice),
    baseline: initialBaseline.map(cloneServer),
    ...intents,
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
    await reorderSurveyQuestions(ctx);
    return { questions: ctx.baseline.map(cloneServer), changed: ctx.appliedSteps > 0 };
  } catch (error: unknown) {
    if (
      ctx.appliedSteps > 0 &&
      !isQuestionSessionExpired(error) &&
      !isQuestionConflict(error) &&
      !signal.aborted
    ) {
      const detail = questionMessage(error, 'Не удалось связаться с сервером.');
      throw new QuestionApiError(
        `Не удалось сохранить все изменения: ${detail} Уже сохранённые шаги учтены, повторите сохранение.`,
        { partial: true },
      );
    }
    throw error;
  }
}
