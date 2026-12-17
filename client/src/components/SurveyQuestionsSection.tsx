import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  hasQuestionChanges,
  isQuestionConflict,
  isQuestionSessionExpired,
  loadQuestions,
  questionMessage,
  syncSurveyQuestions,
  type QuestionEditorStatus,
  type EditableQuestion,
  type ServerQuestion,
} from '../api/questions';
import { QuestionEditor, type EditorQuestion } from './QuestionEditor';
import styles from './SurveyQuestionsSection.module.css';

function editorQuestion(question: EditableQuestion): EditorQuestion {
  const { id, text, type, required } = question;
  return type === 'TEXT' ? { id, text, type, required } : { ...question, type };
}

function editableQuestion(question: EditorQuestion): EditableQuestion {
  return question.type === 'TEXT' ? { ...question, options: [], allowOther: false } : question;
}

interface SurveyQuestionsSectionProps {
  saveDraft?: () => Promise<boolean>;
  focusOnCreate?: boolean;
  surveyId: string;
  onExpired: () => void;
  onStatusChange?: (status: QuestionEditorStatus) => void;
  disabled?: boolean;
  onReadyChange?: (ready: boolean) => void;
}

type ReadyState = {
  surveyId: string;
  status: 'ready';
  questions: EditableQuestion[];
  baseline: ServerQuestion[];
  saving: boolean;
  checkingServer: boolean;
  conflict: boolean;
  serverPreview: ServerQuestion[] | null;
  saveError: string;
  savedNotice: string;
};

type SectionState =
  | { surveyId: string; status: 'loading' }
  | { surveyId: string; status: 'error'; message: string }
  | ReadyState;

function patchReady(
  setState: Dispatch<SetStateAction<SectionState>>,
  surveyId: string,
  patch: Partial<ReadyState>,
) {
  setState((prev) =>
    prev.status === 'ready' && prev.surveyId === surveyId ? { ...prev, ...patch } : prev,
  );
}

interface SaveDeps {
  saveDraft?: () => Promise<boolean>;
  surveyId: string;
  current: ReadyState;
  onExpired: () => void;
  setState: Dispatch<SetStateAction<SectionState>>;
  savingRef: MutableRefObject<boolean>;
  controllerRef: MutableRefObject<AbortController | null>;
}

function saveNotice(combined: boolean, changed: boolean) {
  if (combined) return 'Изменения сохранены.';
  return changed ? 'Вопросы сохранены.' : 'Изменений нет.';
}

async function performSave({
  saveDraft,
  surveyId,
  current,
  onExpired,
  setState,
  savingRef,
  controllerRef,
}: SaveDeps) {
  savingRef.current = true;
  patchReady(setState, surveyId, {
    saving: true,
    checkingServer: false,
    conflict: false,
    serverPreview: null,
    saveError: '',
    savedNotice: '',
  });
  const controller = new AbortController();
  controllerRef.current = controller;

  try {
    if (saveDraft && !(await saveDraft())) {
      if (!controller.signal.aborted)
        patchReady(setState, surveyId, {
          saving: false,
          saveError: 'Проверьте настройки опроса. Вопросы остались в редакторе.',
        });
      return;
    }
    if (controller.signal.aborted) return;
    const result = await syncSurveyQuestions(
      surveyId,
      current.questions,
      current.baseline,
      (nextQuestions, nextBaseline) => {
        if (!controller.signal.aborted) {
          patchReady(setState, surveyId, { questions: nextQuestions, baseline: nextBaseline });
        }
      },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    patchReady(setState, surveyId, {
      questions: result.questions,
      baseline: result.questions,
      saving: false,
      checkingServer: false,
      conflict: false,
      serverPreview: null,
      saveError: '',
      savedNotice: saveNotice(!!saveDraft, result.changed),
    });
  } catch (error: unknown) {
    if (controller.signal.aborted) return;
    if (isQuestionSessionExpired(error)) {
      onExpired();
      return;
    }
    patchReady(setState, surveyId, {
      saving: false,
      conflict: isQuestionConflict(error),
      saveError: questionMessage(error, 'Не удалось сохранить вопросы опроса.'),
      savedNotice: '',
    });
  } finally {
    if (controllerRef.current === controller) {
      controllerRef.current = null;
      savingRef.current = false;
    }
  }
}

function buildReadyState(surveyId: string, loaded: ServerQuestion[]): ReadyState {
  return {
    surveyId,
    status: 'ready',
    questions: loaded,
    baseline: loaded,
    saving: false,
    checkingServer: false,
    conflict: false,
    serverPreview: null,
    saveError: '',
    savedNotice: '',
  };
}

async function fetchServerPreview({
  surveyId,
  onExpired,
  setState,
  savingRef,
  controllerRef,
}: Omit<SaveDeps, 'current'>) {
  savingRef.current = true;
  patchReady(setState, surveyId, {
    checkingServer: true,
    serverPreview: null,
    saveError: '',
    savedNotice: '',
  });
  const controller = new AbortController();
  controllerRef.current = controller;

  try {
    const loaded = await loadQuestions(surveyId, controller.signal);
    if (controller.signal.aborted) return;
    patchReady(setState, surveyId, {
      checkingServer: false,
      serverPreview: loaded,
      saveError: '',
      savedNotice: '',
    });
  } catch (error: unknown) {
    if (controller.signal.aborted) return;
    if (isQuestionSessionExpired(error)) {
      onExpired();
      return;
    }
    patchReady(setState, surveyId, {
      checkingServer: false,
      saveError:
        'Не удалось загрузить актуальный список с сервера. Ваш ввод сохранён; попробуйте снова.',
      savedNotice: '',
    });
  } finally {
    if (controllerRef.current === controller) {
      controllerRef.current = null;
      savingRef.current = false;
    }
  }
}

function useLoadEffect(
  surveyId: string,
  reloadCount: number,
  onExpired: () => void,
  setState: Dispatch<SetStateAction<SectionState>>,
  savingRef: MutableRefObject<boolean>,
  controllerRef: MutableRefObject<AbortController | null>,
) {
  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    savingRef.current = false;

    const controller = new AbortController();
    let active = true;
    loadQuestions(surveyId, controller.signal)
      .then((loaded) => {
        if (active && !controller.signal.aborted) setState(buildReadyState(surveyId, loaded));
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (isQuestionSessionExpired(error)) {
          onExpired();
          return;
        }
        setState({
          surveyId,
          status: 'error',
          message: questionMessage(error, 'Не удалось загрузить вопросы опроса.'),
        });
      });

    return () => {
      active = false;
      controller.abort();
      controllerRef.current?.abort();
      controllerRef.current = null;
      savingRef.current = false;
    };
  }, [surveyId, reloadCount, onExpired, setState, savingRef, controllerRef]);
}

function hasNoOptions(question: EditableQuestion) {
  return question.type !== 'TEXT' && question.options.length === 0;
}

function useSurveyQuestions(
  surveyId: string,
  onExpired: () => void,
  onStatusChange?: (status: QuestionEditorStatus) => void,
  disabled = false,
  saveDraft?: () => Promise<boolean>,
) {
  const [state, setState] = useState<SectionState>({ surveyId, status: 'loading' });
  const [reloadCount, setReloadCount] = useState(0);
  const savingRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);

  useLoadEffect(surveyId, reloadCount, onExpired, setState, savingRef, controllerRef);

  const current: SectionState =
    state.surveyId === surveyId ? state : { surveyId, status: 'loading' };

  const dirty =
    current.status === 'ready' && hasQuestionChanges(current.questions, current.baseline);
  const saving = current.status === 'ready' && (current.saving || current.checkingServer);
  const hasError =
    current.status === 'ready' &&
    (Boolean(current.saveError) || current.conflict || current.serverPreview !== null);

  useEffect(() => {
    onStatusChange?.({ dirty, saving, hasError });
  }, [dirty, saving, hasError, onStatusChange]);

  useEffect(
    () => () => onStatusChange?.({ dirty: false, saving: false, hasError: false }),
    [onStatusChange],
  );

  function updateQuestions(next: EditableQuestion[]) {
    if (savingRef.current || disabled) return;
    patchReady(setState, surveyId, {
      questions: next,
      saveError: current.status === 'ready' && current.conflict ? current.saveError : '',
      savedNotice: '',
    });
  }

  function retryLoad() {
    if (savingRef.current || disabled) return;
    if (current.status === 'ready' && current.conflict) {
      void fetchServerPreview({ surveyId, onExpired, setState, savingRef, controllerRef });
      return;
    }
    setState({ surveyId, status: 'loading' });
    setReloadCount((count) => count + 1);
  }

  function applyServerPreview() {
    if (savingRef.current || disabled || current.status !== 'ready' || !current.serverPreview) {
      return;
    }
    patchReady(setState, surveyId, {
      questions: current.serverPreview,
      baseline: current.serverPreview,
      conflict: false,
      serverPreview: null,
      saveError: '',
      savedNotice: 'Загружен актуальный список с сервера.',
    });
  }

  function keepLocalCopy() {
    if (savingRef.current || disabled) return;
    patchReady(setState, surveyId, { serverPreview: null });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || disabled || current.status !== 'ready' || current.conflict) return;
    if (current.questions.some(hasNoOptions)) {
      patchReady(setState, surveyId, {
        saveError: 'Добавьте хотя бы один вариант ответа.',
        savedNotice: '',
      });
      return;
    }
    const deps = { surveyId, onExpired, setState, savingRef, controllerRef };
    void performSave({ ...deps, saveDraft, current });
  }

  return { current, updateQuestions, retryLoad, applyServerPreview, keepLocalCopy, save };
}

function ConflictPreviewBox({
  preview,
  locked,
  onApply,
  onKeepLocal,
}: {
  preview: readonly ServerQuestion[];
  locked: boolean;
  onApply: () => void;
  onKeepLocal: () => void;
}) {
  return (
    <div role="region" aria-label="Актуальная версия на сервере" className={styles.preview}>
      <p>На сервере сейчас вопросов: {preview.length}. Замена перезапишет ваш локальный ввод.</p>
      {preview.length > 0 && (
        <ol className={styles.previewList}>
          {preview.map((item) => (
            <li key={item.id}>{item.text}</li>
          ))}
        </ol>
      )}
      <div className={styles.actions}>
        <button type="button" disabled={locked} onClick={onApply}>
          Принять версию с сервера
        </button>
        <button type="button" className={styles.retry} disabled={locked} onClick={onKeepLocal}>
          Оставить мой ввод
        </button>
      </div>
    </div>
  );
}

function ReadyQuestionsForm({
  combined,
  focusOnCreate,
  current,
  locked,
  updateQuestions,
  retryLoad,
  applyServerPreview,
  keepLocalCopy,
  save,
}: {
  current: ReadyState;
  combined: boolean;
  focusOnCreate?: boolean;
  locked: boolean;
  updateQuestions: (next: EditableQuestion[]) => void;
  retryLoad: () => void;
  applyServerPreview: () => void;
  keepLocalCopy: () => void;
  save: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const fieldset = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    if (!focusOnCreate) return;
    const add = fieldset.current?.querySelector<HTMLButtonElement>('[data-add-question]');
    add?.focus({ preventScroll: true });
    add?.scrollIntoView?.({ block: 'center' });
  }, [focusOnCreate]);
  return (
    <form
      onSubmit={save}
      onInvalid={(event) => {
        event.preventDefault();
        event.currentTarget.querySelector<HTMLElement>('input:invalid, textarea:invalid')?.focus();
      }}
    >
      <fieldset ref={fieldset} className={styles.fieldset} disabled={locked}>
        <QuestionEditor
          questions={current.questions.map(editorQuestion)}
          onChange={(next) => updateQuestions(next.map(editableQuestion))}
          disabled={locked}
        />
      </fieldset>
      {current.saveError && (
        <p role="alert" className={styles.error}>
          {current.saveError}
        </p>
      )}
      {current.savedNotice && (
        <p role="status" className={styles.status}>
          {current.savedNotice}
        </p>
      )}
      <div className={styles.actions}>
        <button type="submit" disabled={locked || current.conflict}>
          {current.saving ? 'Сохраняем вопросы…' : combined ? 'Сохранить всё' : 'Сохранить вопросы'}
        </button>
        {current.conflict && (
          <button type="button" className={styles.retry} disabled={locked} onClick={retryLoad}>
            {current.checkingServer ? 'Проверяем сервер…' : 'Загрузить с сервера'}
          </button>
        )}
      </div>
      {current.serverPreview !== null && (
        <ConflictPreviewBox
          preview={current.serverPreview}
          locked={locked}
          onApply={applyServerPreview}
          onKeepLocal={keepLocalCopy}
        />
      )}
    </form>
  );
}

export function SurveyQuestionsSection({
  saveDraft,
  focusOnCreate,
  surveyId,
  onExpired,
  onStatusChange,
  onReadyChange,
  disabled = false,
}: SurveyQuestionsSectionProps) {
  const headingId = useId();
  const { current, updateQuestions, retryLoad, applyServerPreview, keepLocalCopy, save } =
    useSurveyQuestions(surveyId, onExpired, onStatusChange, disabled, saveDraft);
  const ready = current.status === 'ready' && current.baseline.length > 0;
  useLayoutEffect(() => {
    onReadyChange?.(ready);
  }, [ready, onReadyChange]);

  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.heading}>
        Вопросы
      </h2>
      {current.status === 'loading' && <p role="status">Загружаем вопросы…</p>}
      {current.status === 'error' && (
        <>
          <p role="alert" className={styles.error}>
            {current.message}
          </p>
          <button type="button" className={styles.retry} disabled={disabled} onClick={retryLoad}>
            Повторить загрузку
          </button>
        </>
      )}
      {current.status === 'ready' && (
        <ReadyQuestionsForm
          combined={!!saveDraft}
          focusOnCreate={focusOnCreate}
          current={current}
          locked={disabled || current.saving || current.checkingServer}
          updateQuestions={updateQuestions}
          retryLoad={retryLoad}
          applyServerPreview={applyServerPreview}
          keepLocalCopy={keepLocalCopy}
          save={save}
        />
      )}
    </section>
  );
}
