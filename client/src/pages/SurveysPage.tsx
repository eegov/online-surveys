import { useEffect, useState } from 'react';
import { fetchSurveys, type SurveySummary } from '../api/surveys';
import { SurveyList } from '../components/SurveyList';

type State = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; surveys: SurveySummary[] };

interface Props {
  userId: string | number;
  onUnauthorized: () => void;
  checkSession: () => void;
}

export function SurveysPage({ userId, onUnauthorized, checkSession }: Props) {
  useEffect(() => {
    function onReturn() {
      if (document.visibilityState === 'visible') checkSession();
    }
    function onRestore(event: PageTransitionEvent) {
      if (event.persisted) onReturn();
    }
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onRestore);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onRestore);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [checkSession]);

  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    if (state.kind !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    fetchSurveys(signal, userId)
      .then((surveys) => {
        if (signal.aborted) return;
        if (surveys === null) onUnauthorized();
        else setState({ kind: 'ready', surveys });
      })
      .catch(() => {
        if (!signal.aborted) setState({ kind: 'error' });
      });
    return () => controller.abort();
  }, [state.kind, onUnauthorized, userId]);

  return (
    <section>
      <h1>Мои опросы</h1>
      {state.kind === 'loading' && <p role="status">Загружаем опросы…</p>}
      {state.kind === 'error' && (
        <>
          <p role="alert" className="status-down">
            Не удалось загрузить опросы.
          </p>
          <button type="button" onClick={() => setState({ kind: 'loading' })}>
            Повторить загрузку
          </button>
        </>
      )}
      {state.kind === 'ready' && <SurveyList surveys={state.surveys} />}
    </section>
  );
}
