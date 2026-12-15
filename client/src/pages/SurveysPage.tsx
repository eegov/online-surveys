import { useEffect, useState } from 'react';
import { fetchSurveys, type SurveySummary } from '../api/surveys';
import { SurveyList } from '../components/SurveyList';

type State = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; surveys: SurveySummary[] };

export function SurveysPage({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    if (state.kind !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    fetchSurveys(signal)
      .then((surveys) => {
        if (signal.aborted) return;
        if (surveys === null) onUnauthorized();
        else setState({ kind: 'ready', surveys });
      })
      .catch(() => {
        if (!signal.aborted) setState({ kind: 'error' });
      });
    return () => controller.abort();
  }, [state.kind, onUnauthorized]);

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
