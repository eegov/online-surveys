import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  buildRespondentUrl,
  expectedStatusFor,
  isPublicationSessionExpired,
  loadPublication,
  PublicationApiError,
  publicationMessage,
  runPublicationAction,
  statusLabels,
  type PublicationAction,
  type SurveyPublication,
} from '../api/publication';
import styles from './SurveyPublicationSection.module.css';

interface SurveyPublicationSectionProps {
  surveyId: string;
  onExpired: () => void;
}

type ReadyState = {
  surveyId: string;
  status: 'ready';
  publication: SurveyPublication;
  busy: boolean;
  error: string;
  notice: string;
};

type SectionState =
  | { surveyId: string; status: 'loading' }
  | { surveyId: string; status: 'error'; message: string }
  | ReadyState;

const actionNotices: Record<PublicationAction, string> = {
  publish: 'Опрос опубликован. Ссылка готова для респондентов.',
  close: 'Приём ответов закрыт. Ссылка сохранена.',
  reopen: 'Приём ответов снова открыт по прежней ссылке.',
};

const primaryActionConfig: Record<
  SurveyPublication['status'],
  { action: PublicationAction; label: string; pending: string; hint?: string }
> = {
  DRAFT: {
    action: 'publish',
    label: 'Опубликовать опрос',
    pending: 'Публикуем…',
    hint: 'Опубликуйте опрос, чтобы получить ссылку для респондентов.',
  },
  PUBLISHED: {
    action: 'close',
    label: 'Закрыть приём ответов',
    pending: 'Закрываем…',
  },
  CLOSED: {
    action: 'reopen',
    label: 'Открыть приём снова',
    pending: 'Открываем…',
    hint: 'Приём ответов остановлен. Ссылка сохранена и продолжит работать после повторного открытия.',
  },
};

function patchReady(
  setState: Dispatch<SetStateAction<SectionState>>,
  surveyId: string,
  patch: Partial<ReadyState>,
) {
  setState((prev) =>
    prev.status === 'ready' && prev.surveyId === surveyId ? { ...prev, ...patch } : prev,
  );
}

function applyReconciledState(
  surveyId: string,
  action: PublicationAction,
  error: PublicationApiError,
  fresh: SurveyPublication,
  setState: Dispatch<SetStateAction<SectionState>>,
) {
  if (error.uncertain && fresh.status === expectedStatusFor(action)) {
    patchReady(setState, surveyId, {
      publication: fresh,
      busy: false,
      error: '',
      notice: 'Ответ сервера был потерян, но изменение применилось. Показано актуальное состояние.',
    });
    return;
  }
  const detail = error.conflict
    ? `${error.message} Показано актуальное состояние.`
    : 'Ответ сервера потерян, показано актуальное состояние. Попробуйте повторить действие.';
  patchReady(setState, surveyId, { publication: fresh, busy: false, error: detail, notice: '' });
}

async function reconcileAfterFailure(
  surveyId: string,
  action: PublicationAction,
  error: unknown,
  signal: AbortSignal,
  onExpired: () => void,
  setState: Dispatch<SetStateAction<SectionState>>,
) {
  const needsSync = error instanceof PublicationApiError && (error.conflict || error.uncertain);
  if (!needsSync) {
    patchReady(setState, surveyId, {
      busy: false,
      error: publicationMessage(error, 'Не удалось изменить состояние опроса.'),
      notice: '',
    });
    return;
  }

  try {
    const fresh = await loadPublication(surveyId, signal);
    if (!signal.aborted) applyReconciledState(surveyId, action, error, fresh, setState);
  } catch (reloadError: unknown) {
    if (signal.aborted) return;
    if (isPublicationSessionExpired(reloadError)) {
      onExpired();
      return;
    }
    patchReady(setState, surveyId, {
      busy: false,
      error:
        'Ответ сервера потерян, не удалось проверить актуальное состояние. Нажмите «Обновить состояние».',
      notice: '',
    });
  }
}

interface ActionDeps {
  surveyId: string;
  action: PublicationAction;
  onExpired: () => void;
  setState: Dispatch<SetStateAction<SectionState>>;
  busyRef: MutableRefObject<boolean>;
  controllerRef: MutableRefObject<AbortController | null>;
}

async function executeAction({
  surveyId,
  action,
  onExpired,
  setState,
  busyRef,
  controllerRef,
}: ActionDeps) {
  busyRef.current = true;
  patchReady(setState, surveyId, { busy: true, error: '', notice: '' });
  const controller = new AbortController();
  controllerRef.current = controller;

  try {
    const updated = await runPublicationAction(surveyId, action, controller.signal);
    if (controller.signal.aborted) return;
    patchReady(setState, surveyId, {
      publication: updated,
      busy: false,
      error: '',
      notice: actionNotices[action],
    });
  } catch (error: unknown) {
    if (controller.signal.aborted) return;
    if (isPublicationSessionExpired(error)) {
      onExpired();
      return;
    }
    await reconcileAfterFailure(surveyId, action, error, controller.signal, onExpired, setState);
  } finally {
    if (controllerRef.current === controller) {
      controllerRef.current = null;
      busyRef.current = false;
    }
  }
}

function usePublication(surveyId: string, onExpired: () => void) {
  const [state, setState] = useState<SectionState>({ surveyId, status: 'loading' });
  const [reloadCount, setReloadCount] = useState(0);
  const busyRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    busyRef.current = false;

    const controller = new AbortController();
    let active = true;
    loadPublication(surveyId, controller.signal)
      .then((publication) => {
        if (!active || controller.signal.aborted) return;
        setState({ surveyId, status: 'ready', publication, busy: false, error: '', notice: '' });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (isPublicationSessionExpired(error)) {
          onExpired();
          return;
        }
        setState({
          surveyId,
          status: 'error',
          message: publicationMessage(error, 'Не удалось загрузить состояние публикации.'),
        });
      });

    return () => {
      active = false;
      controller.abort();
      controllerRef.current?.abort();
      controllerRef.current = null;
      busyRef.current = false;
    };
  }, [surveyId, reloadCount, onExpired]);

  const current: SectionState =
    state.surveyId === surveyId ? state : { surveyId, status: 'loading' };

  function refresh() {
    if (busyRef.current) return;
    setState({ surveyId, status: 'loading' });
    setReloadCount((count) => count + 1);
  }

  function trigger(action: PublicationAction) {
    if (busyRef.current || current.status !== 'ready') return;
    void executeAction({ surveyId, action, onExpired, setState, busyRef, controllerRef });
  }

  async function copyLink(fullUrl: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no-clipboard');
      await navigator.clipboard.writeText(fullUrl);
      patchReady(setState, surveyId, { error: '', notice: 'Ссылка скопирована.' });
    } catch {
      patchReady(setState, surveyId, {
        error: 'Не удалось скопировать автоматически. Скопируйте ссылку из поля вручную.',
        notice: '',
      });
    }
  }

  return { current, refresh, trigger, copyLink };
}

function PublicationLink({
  fullUrl,
  busy,
  onCopy,
}: {
  fullUrl: string;
  busy: boolean;
  onCopy: (url: string) => void;
}) {
  const linkInputId = useId();
  return (
    <div className={styles.linkBox}>
      <label htmlFor={linkInputId}>Ссылка для респондентов</label>
      <div className={styles.linkRow}>
        <input id={linkInputId} type="url" readOnly value={fullUrl} />
        <button
          type="button"
          className={styles.secondary}
          disabled={busy}
          onClick={() => void onCopy(fullUrl)}
        >
          Копировать ссылку
        </button>
      </div>
    </div>
  );
}

function PublicationControls({
  ready,
  refresh,
  trigger,
  copyLink,
}: {
  ready: ReadyState;
  refresh: () => void;
  trigger: (action: PublicationAction) => void;
  copyLink: (url: string) => void;
}) {
  const { publication, busy } = ready;
  const fullUrl = publication.publicPath ? buildRespondentUrl(publication.publicPath) : null;
  const primary = primaryActionConfig[publication.status];

  return (
    <>
      <p className={styles.statusRow}>
        <span>Статус:</span>
        <span className={styles.badge} data-status={publication.status}>
          {statusLabels[publication.status]}
        </span>
      </p>
      {primary.hint && <p className={styles.hint}>{primary.hint}</p>}
      {fullUrl && <PublicationLink fullUrl={fullUrl} busy={busy} onCopy={copyLink} />}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          disabled={busy}
          onClick={() => trigger(primary.action)}
        >
          {busy ? primary.pending : primary.label}
        </button>
        <button type="button" className={styles.secondary} disabled={busy} onClick={refresh}>
          Обновить состояние
        </button>
      </div>
      {ready.error && (
        <p role="alert" className={styles.error}>
          {ready.error}
        </p>
      )}
      {ready.notice && (
        <p role="status" className={styles.notice}>
          {ready.notice}
        </p>
      )}
    </>
  );
}

export function SurveyPublicationSection({ surveyId, onExpired }: SurveyPublicationSectionProps) {
  const headingId = useId();
  const { current, refresh, trigger, copyLink } = usePublication(surveyId, onExpired);

  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.heading}>
        Публикация и ссылка
      </h2>
      {current.status === 'loading' && <p role="status">Загружаем состояние публикации…</p>}
      {current.status === 'error' && (
        <>
          <p role="alert" className={styles.error}>
            {current.message}
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={refresh}>
              Повторить загрузку
            </button>
          </div>
        </>
      )}
      {current.status === 'ready' && (
        <PublicationControls
          ready={current}
          refresh={refresh}
          trigger={trigger}
          copyLink={copyLink}
        />
      )}
    </section>
  );
}
