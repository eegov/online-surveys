import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Link, useLocation, useNavigationType, useParams } from 'react-router';
import { SessionExpiredError } from '../api/auth';
import { draftMessage, loadDraft, type Draft } from '../api/drafts';
import type { QuestionEditorStatus } from '../api/questions';
import { SurveyQuestionsSection } from '../components/SurveyQuestionsSection';
import { DraftForm, type DraftFormStatus } from '../components/DraftForm';
import {
  SurveyPublicationSection,
  type PublicationGuard,
} from '../components/SurveyPublicationSection';
import styles from './SurveyEditorPage.module.css';

type Props = {
  leaveMessageRef: MutableRefObject<string | null>;
  userId: number | string;
  onExpired: () => void;
  onAccessLost: () => void;
};
type State =
  { kind: 'loading' } | { kind: 'ready'; draft: Draft } | { kind: 'error'; message: string };

const cleanQuestions: QuestionEditorStatus = { dirty: false, saving: false, hasError: false };
const cleanDraft: DraftFormStatus = { dirty: false, busy: false };
const leaveMessage = 'Есть несохранённые изменения. Покинуть страницу без сохранения?';

function useUnsavedNavigationGuard(
  active: boolean,
  leaveMessageRef: MutableRefObject<string | null>,
) {
  useEffect(() => {
    leaveMessageRef.current = active ? leaveMessage : null;
    if (!active) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      leaveMessageRef.current = null;
    };
  }, [active, leaveMessageRef]);
}

function NewDraftSection({ userId, onExpired, leaveMessageRef }: Props) {
  const [status, setStatus] = useState(cleanDraft);
  useUnsavedNavigationGuard(status.dirty, leaveMessageRef);
  return <DraftForm userId={userId} onExpired={onExpired} onStatusChange={setStatus} />;
}

function publishBlockedReason(status: DraftFormStatus, changed: boolean, ready: boolean) {
  if (status.dirty || status.error || changed)
    return 'Сначала сохраните изменения опроса и вопросов.';
  if (!ready) return 'Для публикации нужен хотя бы один сохранённый вопрос.';
}

function useEditorGuard() {
  const { state } = useLocation();
  const navigationType = useNavigationType();
  const focusOnCreate = navigationType === 'REPLACE' && state?.created === true;
  const [guard, setGuard] = useState<PublicationGuard>({ published: false, unconfirmed: true });
  const [showQuestions, setShowQuestions] = useState(false);
  const reportGuard = useCallback((next: PublicationGuard) => {
    setGuard(next);
    // После публикации GET вопросов вернёт 409. Уже открытый ввод сохраняем до ухода.
    if (!next.published && !next.unconfirmed) setShowQuestions(true);
  }, []);
  return { guard, showQuestions, reportGuard, focusOnCreate };
}

function useCombinedSave(metadataChanged: boolean, questionsChanged: boolean) {
  const saveRef = useRef<(() => Promise<boolean>) | null>(null);
  const saveDraft =
    metadataChanged && questionsChanged
      ? () => saveRef.current?.() ?? Promise.resolve(false)
      : undefined;
  return { saveRef, saveDraft };
}

function ReadyDraftSections({
  userId,
  onExpired,
  leaveMessageRef,
  draft,
  onSaved,
  onAccessLost,
}: Props & { draft: Draft; onSaved: (saved: Draft) => void }) {
  const [status, setStatus] = useState<DraftFormStatus>(cleanDraft);
  const [draftBusy, setDraftBusy] = useState(false);
  const [questions, setQuestions] = useState(cleanQuestions);
  const { guard, showQuestions, reportGuard, focusOnCreate } = useEditorGuard();
  const [publishing, setPublishing] = useState(false);
  const [ready, setReady] = useState(false);
  const locked = publishing || guard.unconfirmed;
  const { saveRef, saveDraft } = useCombinedSave(status.dirty, questions.dirty);
  const changed = questions.dirty || questions.hasError;
  useUnsavedNavigationGuard(status.dirty || changed || questions.saving, leaveMessageRef);
  return (
    <>
      <DraftForm
        userId={userId}
        draft={draft}
        onExpired={onExpired}
        stayOnSave={changed}
        saveRef={saveRef}
        combined={!!saveDraft}
        onBusyChange={setDraftBusy}
        blockActions={questions.saving || locked}
        freezeFields={locked}
        allowDelete={!guard.published}
        settingsLocked={guard.published}
        onSaved={onSaved}
        onStatusChange={setStatus}
      />
      {showQuestions && (
        <SurveyQuestionsSection
          surveyId={draft.id}
          onExpired={onExpired}
          onStatusChange={setQuestions}
          disabled={draftBusy || locked || guard.published}
          onReadyChange={setReady}
          focusOnCreate={focusOnCreate}
          saveDraft={saveDraft}
        />
      )}
      <SurveyPublicationSection
        surveyId={draft.id}
        onExpired={onExpired}
        onAccessLost={onAccessLost}
        onGuardChange={reportGuard}
        onBusyChange={setPublishing}
        disabled={draftBusy || questions.saving}
        publishBlockedReason={publishBlockedReason(status, changed, ready)}
      />
    </>
  );
}

export function SurveyEditorPage(props: Props) {
  const { id } = useParams();
  return (
    <section className={styles.editor}>
      <h1>{id ? 'Редактирование опроса' : 'Новый опрос'}</h1>
      {id ? <ExistingDraft {...props} key={id} id={id} /> : <NewDraftSection {...props} />}
    </section>
  );
}

function ExistingDraft({
  id,
  userId,
  onExpired,
  onAccessLost,
  leaveMessageRef,
}: Props & { id: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    if (state.kind !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    loadDraft(id, signal)
      .then((draft) => {
        if (!signal.aborted) setState({ kind: 'ready', draft });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof SessionExpiredError) onExpired();
        else
          setState({ kind: 'error', message: draftMessage(error, 'Не удалось загрузить опрос.') });
      });
    return () => controller.abort();
  }, [id, onExpired, state.kind]);

  if (state.kind === 'ready')
    return (
      <ReadyDraftSections
        userId={userId}
        leaveMessageRef={leaveMessageRef}
        draft={state.draft}
        onExpired={onExpired}
        onAccessLost={() => {
          setState({ kind: 'error', message: 'Опрос недоступен.' });
          onAccessLost();
        }}
        onSaved={(draft) => setState({ kind: 'ready', draft })}
      />
    );
  return (
    <>
      {state.kind === 'loading' ? (
        <p role="status">Загружаем опрос…</p>
      ) : (
        <>
          <p role="alert" className="status-down">
            {state.message}
          </p>
          <button type="button" onClick={() => setState({ kind: 'loading' })}>
            Повторить загрузку
          </button>
        </>
      )}
      <Link to="/surveys">К списку опросов</Link>
    </>
  );
}
