import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  buildRespondentUrl,
  expectedStatusFor,
  isPublicationAccessLost,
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

export interface PublicationGuard {
  published: boolean;
  unconfirmed: boolean;
}

const openGuard: PublicationGuard = { published: false, unconfirmed: false };

interface SurveyPublicationSectionProps {
  surveyId: string;
  onExpired: () => void;
  onAccessLost?: () => void;
  disabled?: boolean;
  publishBlockedReason?: string;
  onPublicationChange?: (publication: SurveyPublication | null) => void;
  onGuardChange?: (guard: PublicationGuard) => void;
  onBusyChange?: (busy: boolean) => void;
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

function clearOnAccessLost(
  surveyId: string,
  error: unknown,
  setState: Dispatch<SetStateAction<SectionState>>,
  onAccessLost?: () => void,
) {
  setState({
    surveyId,
    status: 'error',
    message: publicationMessage(error, 'Опрос не найден.'),
  });
  onAccessLost?.();
}

function applyReconciledState(
  surveyId: string,
  action: PublicationAction,
  error: PublicationApiError,
  fresh: SurveyPublication,
  setState: Dispatch<SetStateAction<SectionState>>,
  noteStatus: (publication: SurveyPublication) => void,
) {
  noteStatus(fresh);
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

interface ActionDeps {
  surveyId: string;
  action: PublicationAction;
  onExpired: () => void;
  onAccessLost?: () => void;
  onBusyChange?: (busy: boolean) => void;
  noteStatus: (publication: SurveyPublication) => void;
  markUnconfirmed: () => void;
  setState: Dispatch<SetStateAction<SectionState>>;
  busyRef: MutableRefObject<boolean>;
  controllerRef: MutableRefObject<AbortController | null>;
}

async function reconcileAfterFailure(deps: ActionDeps, error: unknown, signal: AbortSignal) {
  const { surveyId, action, onExpired, onAccessLost, setState } = deps;
  if (isPublicationAccessLost(error)) {
    clearOnAccessLost(surveyId, error, setState, onAccessLost);
    return;
  }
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
    if (!signal.aborted) {
      applyReconciledState(surveyId, action, error, fresh, setState, deps.noteStatus);
    }
  } catch (reloadError: unknown) {
    if (signal.aborted) return;
    if (isPublicationSessionExpired(reloadError)) {
      onExpired();
      return;
    }
    if (isPublicationAccessLost(reloadError)) {
      clearOnAccessLost(surveyId, reloadError, setState, onAccessLost);
      return;
    }
    deps.markUnconfirmed();
    patchReady(setState, surveyId, {
      busy: false,
      error:
        'Ответ сервера потерян, не удалось проверить актуальное состояние. Нажмите «Обновить состояние».',
      notice: '',
    });
  }
}

async function executeAction(deps: ActionDeps) {
  const { surveyId, action, onExpired, onBusyChange, setState, busyRef, controllerRef } = deps;
  busyRef.current = true;
  onBusyChange?.(true);
  patchReady(setState, surveyId, { busy: true, error: '', notice: '' });
  const controller = new AbortController();
  controllerRef.current = controller;

  try {
    const updated = await runPublicationAction(surveyId, action, controller.signal);
    if (controller.signal.aborted) return;
    deps.noteStatus(updated);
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
    await reconcileAfterFailure(deps, error, controller.signal);
  } finally {
    if (controllerRef.current === controller) {
      controllerRef.current = null;
      busyRef.current = false;
      onBusyChange?.(false);
    }
  }
}

interface CallbackRefs {
  onExpired: () => void;
  onAccessLost?: () => void;
  onBusyChange?: (busy: boolean) => void;
  noteStatus: (publication: SurveyPublication) => void;
}

interface LoadDeps {
  surveyId: string;
  reloadCount: number;
  callbacksRef: MutableRefObject<CallbackRefs>;
  setState: Dispatch<SetStateAction<SectionState>>;
  busyRef: MutableRefObject<boolean>;
  controllerRef: MutableRefObject<AbortController | null>;
}

function useLoadPublication({
  surveyId,
  reloadCount,
  callbacksRef,
  setState,
  busyRef,
  controllerRef,
}: LoadDeps) {
  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    busyRef.current = false;
    callbacksRef.current.onBusyChange?.(false);

    const controller = new AbortController();
    const stopBusy = callbacksRef.current.onBusyChange;
    let active = true;
    loadPublication(surveyId, controller.signal)
      .then((publication) => {
        if (!active || controller.signal.aborted) return;
        callbacksRef.current.noteStatus(publication);
        setState({ surveyId, status: 'ready', publication, busy: false, error: '', notice: '' });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (isPublicationSessionExpired(error)) {
          callbacksRef.current.onExpired();
          return;
        }
        setState({
          surveyId,
          status: 'error',
          message: publicationMessage(error, 'Не удалось загрузить состояние публикации.'),
        });
        if (isPublicationAccessLost(error)) callbacksRef.current.onAccessLost?.();
      });

    return () => {
      active = false;
      controller.abort();
      controllerRef.current?.abort();
      controllerRef.current = null;
      busyRef.current = false;
      stopBusy?.(false);
    };
  }, [surveyId, reloadCount, callbacksRef, setState, busyRef, controllerRef]);
}

function usePublicationGuard() {
  const [lock, setLock] = useState<PublicationGuard>(openGuard);
  const noteStatus = useCallback(
    (confirmed: SurveyPublication) =>
      setLock((prev) => ({
        published: prev.published || confirmed.status !== 'DRAFT',
        unconfirmed: false,
      })),
    [],
  );
  const markUnconfirmed = useCallback(
    () => setLock((prev) => ({ ...prev, unconfirmed: true })),
    [],
  );
  return { lock, noteStatus, markUnconfirmed };
}

function useRefreshOnReturn(ready: boolean, refresh: () => void) {
  useEffect(() => {
    if (!ready) return;
    function onReturn() {
      if (document.visibilityState === 'visible') refresh();
    }
    document.addEventListener('visibilitychange', onReturn);
    return () => document.removeEventListener('visibilitychange', onReturn);
  }, [ready, refresh]);
}

function usePublication(props: SurveyPublicationSectionProps) {
  const {
    surveyId,
    onExpired,
    onAccessLost,
    disabled = false,
    publishBlockedReason,
    onPublicationChange,
    onGuardChange,
    onBusyChange,
  } = props;
  const [state, setState] = useState<SectionState>({ surveyId, status: 'loading' });
  const { lock, noteStatus, markUnconfirmed } = usePublicationGuard();
  const [reloadCount, setReloadCount] = useState(0);
  const busyRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const callbacksRef = useRef<CallbackRefs>({ onExpired, onAccessLost, onBusyChange, noteStatus });
  useEffect(() => {
    callbacksRef.current = { onExpired, onAccessLost, onBusyChange, noteStatus };
  });

  useLoadPublication({
    surveyId,
    reloadCount,
    callbacksRef,
    setState,
    busyRef,
    controllerRef,
  });

  const current: SectionState =
    state.surveyId === surveyId ? state : { surveyId, status: 'loading' };
  const publication = current.status === 'ready' ? current.publication : null;

  useEffect(() => {
    onPublicationChange?.(publication);
  }, [publication, onPublicationChange]);

  useEffect(() => () => onPublicationChange?.(null), [onPublicationChange]);

  useLayoutEffect(() => {
    onGuardChange?.(
      current.status === 'ready' || lock.published ? lock : { ...lock, unconfirmed: true },
    );
  }, [current.status, lock, onGuardChange]);

  const refresh = useCallback(() => {
    if (busyRef.current || disabled) return;
    setState({ surveyId, status: 'loading' });
    setReloadCount((count) => count + 1);
  }, [disabled, surveyId]);
  useRefreshOnReturn(current.status === 'ready', refresh);

  function trigger(action: PublicationAction) {
    if (busyRef.current || disabled || lock.unconfirmed || current.status !== 'ready') return;
    if (action === 'publish' && publishBlockedReason) return;
    void executeAction({
      surveyId,
      action,
      onExpired,
      onAccessLost,
      onBusyChange,
      noteStatus,
      markUnconfirmed,
      setState,
      busyRef,
      controllerRef,
    });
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

  return { current, lock, refresh, trigger, copyLink };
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

function PublicationFeedback({ error, notice }: { error: string; notice: string }) {
  return (
    <>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
    </>
  );
}

function hintFor(
  publication: SurveyPublication,
  publishBlockedReason: string | undefined,
  unconfirmed: boolean,
): string | undefined {
  if (unconfirmed) {
    return 'Статус не подтверждён. Обновите состояние, чтобы продолжить.';
  }
  if (publication.status === 'DRAFT' && publishBlockedReason) return publishBlockedReason;
  return primaryActionConfig[publication.status].hint;
}

function needsRefresh(unconfirmed: boolean, error: string) {
  return unconfirmed || Boolean(error);
}

function PublicationControls({
  ready,
  disabled,
  unconfirmed,
  publishBlockedReason,
  refresh,
  trigger,
  copyLink,
}: {
  ready: ReadyState;
  disabled: boolean;
  unconfirmed: boolean;
  publishBlockedReason?: string;
  refresh: () => void;
  trigger: (action: PublicationAction) => void;
  copyLink: (url: string) => void;
}) {
  const { publication, busy } = ready;
  const fullUrl = publication.publicPath ? buildRespondentUrl(publication.publicPath) : null;
  const primary = primaryActionConfig[publication.status];
  const publishBlocked = publication.status === 'DRAFT' && Boolean(publishBlockedReason);
  const hintText = hintFor(publication, publishBlockedReason, unconfirmed);
  const locked = busy || disabled;

  return (
    <>
      <p className={styles.statusRow}>
        <span>Статус:</span>
        <span className={styles.badge} data-status={publication.status}>
          {statusLabels[publication.status]}
        </span>
      </p>
      {hintText && <p className={styles.hint}>{hintText}</p>}
      {fullUrl && <PublicationLink fullUrl={fullUrl} busy={busy} onCopy={copyLink} />}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          disabled={locked || publishBlocked || unconfirmed}
          onClick={() => trigger(primary.action)}
        >
          {busy ? primary.pending : primary.label}
        </button>
        {needsRefresh(unconfirmed, ready.error) && (
          <button type="button" className={styles.secondary} disabled={locked} onClick={refresh}>
            Обновить состояние
          </button>
        )}
      </div>
      <PublicationFeedback error={ready.error} notice={ready.notice} />
    </>
  );
}

export function SurveyPublicationSection(props: SurveyPublicationSectionProps) {
  return <PublicationPanel key={props.surveyId} {...props} />;
}

function PublicationPanel(props: SurveyPublicationSectionProps) {
  const { disabled = false, publishBlockedReason } = props;
  const headingId = useId();
  const { current, lock, refresh, trigger, copyLink } = usePublication(props);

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
            <button
              type="button"
              className={styles.secondary}
              disabled={disabled}
              onClick={refresh}
            >
              Повторить загрузку
            </button>
          </div>
        </>
      )}
      {current.status === 'ready' && (
        <PublicationControls
          ready={current}
          disabled={disabled}
          unconfirmed={lock.unconfirmed}
          publishBlockedReason={publishBlockedReason}
          refresh={refresh}
          trigger={trigger}
          copyLink={copyLink}
        />
      )}
    </section>
  );
}
