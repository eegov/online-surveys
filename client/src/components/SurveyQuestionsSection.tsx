import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  isQuestionSessionExpired,
  loadQuestions,
  questionMessage,
  syncSurveyQuestions,
  type ServerQuestion,
} from '../api/questions';
import { QuestionEditor, type ChoiceQuestion } from './QuestionEditor';
import styles from './SurveyQuestionsSection.module.css';

interface SurveyQuestionsSectionProps {
  surveyId: string;
  onExpired: () => void;
}

type ReadyState = {
  surveyId: string;
  status: 'ready';
  questions: ChoiceQuestion[];
  baseline: ServerQuestion[];
  saving: boolean;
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
  surveyId: string;
  current: ReadyState;
  onExpired: () => void;
  setState: Dispatch<SetStateAction<SectionState>>;
  savingRef: MutableRefObject<boolean>;
  controllerRef: MutableRefObject<AbortController | null>;
}

async function performSave({
  surveyId,
  current,
  onExpired,
  setState,
  savingRef,
  controllerRef,
}: SaveDeps) {
  savingRef.current = true;
  patchReady(setState, surveyId, { saving: true, saveError: '', savedNotice: '' });
  const controller = new AbortController();
  controllerRef.current = controller;

  try {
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
      saveError: '',
      savedNotice: result.changed ? 'Вопросы сохранены.' : 'Изменений нет.',
    });
  } catch (error: unknown) {
    if (controller.signal.aborted) return;
    if (isQuestionSessionExpired(error)) {
      onExpired();
      return;
    }
    patchReady(setState, surveyId, {
      saving: false,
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

function useSurveyQuestions(surveyId: string, onExpired: () => void) {
  const [state, setState] = useState<SectionState>({ surveyId, status: 'loading' });
  const [reloadCount, setReloadCount] = useState(0);
  const savingRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    savingRef.current = false;

    const controller = new AbortController();
    let active = true;
    loadQuestions(surveyId, controller.signal)
      .then((loaded) => {
        if (!active || controller.signal.aborted) return;
        setState({
          surveyId,
          status: 'ready',
          questions: loaded,
          baseline: loaded,
          saving: false,
          saveError: '',
          savedNotice: '',
        });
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
  }, [surveyId, reloadCount, onExpired]);

  const current: SectionState =
    state.surveyId === surveyId ? state : { surveyId, status: 'loading' };

  function updateQuestions(next: ChoiceQuestion[]) {
    patchReady(setState, surveyId, { questions: next, saveError: '', savedNotice: '' });
  }

  function retryLoad() {
    setState({ surveyId, status: 'loading' });
    setReloadCount((count) => count + 1);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || current.status !== 'ready') return;
    if (current.questions.some((question) => question.options.length === 0)) {
      patchReady(setState, surveyId, {
        saveError: 'Добавьте хотя бы один вариант ответа.',
        savedNotice: '',
      });
      return;
    }
    void performSave({ surveyId, current, onExpired, setState, savingRef, controllerRef });
  }

  return { current, updateQuestions, retryLoad, save };
}

export function SurveyQuestionsSection({ surveyId, onExpired }: SurveyQuestionsSectionProps) {
  const headingId = useId();
  const { current, updateQuestions, retryLoad, save } = useSurveyQuestions(surveyId, onExpired);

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
          <button type="button" className={styles.retry} onClick={retryLoad}>
            Повторить загрузку
          </button>
        </>
      )}
      {current.status === 'ready' && (
        <form onSubmit={save}>
          <fieldset className={styles.fieldset} disabled={current.saving}>
            <QuestionEditor questions={current.questions} onChange={updateQuestions} />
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
            <button type="submit" disabled={current.saving}>
              {current.saving ? 'Сохраняем вопросы…' : 'Сохранить вопросы'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
