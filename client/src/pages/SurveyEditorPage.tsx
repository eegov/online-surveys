import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { SessionExpiredError } from '../api/auth';
import { draftMessage, loadDraft, type Draft } from '../api/drafts';
import { DraftForm } from '../components/DraftForm';
import styles from './SurveyEditorPage.module.css';

type Props = { userId: number | string; onExpired: () => void };
type State =
  { kind: 'loading' } | { kind: 'ready'; draft: Draft } | { kind: 'error'; message: string };

export function SurveyEditorPage({ userId, onExpired }: Props) {
  const { id } = useParams();
  return (
    <section className={styles.editor}>
      <h1>{id ? 'Редактирование опроса' : 'Новый опрос'}</h1>
      {id ? (
        <ExistingDraft userId={userId} key={id} id={id} onExpired={onExpired} />
      ) : (
        <DraftForm userId={userId} onExpired={onExpired} />
      )}
    </section>
  );
}

function ExistingDraft({ id, userId, onExpired }: Props & { id: string }) {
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
    return <DraftForm userId={userId} draft={state.draft} onExpired={onExpired} />;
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
