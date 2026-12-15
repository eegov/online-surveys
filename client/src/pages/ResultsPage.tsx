import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { fetchResults } from '../api/results';
import { SurveyResults, type SurveyResultsData } from '../components/SurveyResults';

interface Props {
  userId: number | string;
  onExpired: () => void;
  checkSession: () => void;
}

type State = 'loading' | 'forbidden' | 'error' | SurveyResultsData;

function ResultsView({ id, userId, onExpired, checkSession }: Props & { id: string }) {
  const [state, setState] = useState<State>('loading');

  useEffect(() => {
    function refresh() {
      if (document.visibilityState === 'visible') checkSession();
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [checkSession]);

  useEffect(() => {
    if (state !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    fetchResults(id, userId, signal)
      .then((result) => {
        if (signal.aborted) return;
        if (result === 'expired') onExpired();
        else setState(result);
      })
      .catch(() => {
        if (!signal.aborted) setState('error');
      });
    return () => controller.abort();
  }, [id, userId, onExpired, state]);

  if (state === 'error')
    return <SurveyResults status="error" onRetry={() => setState('loading')} />;
  if (typeof state === 'string') return <SurveyResults status={state} />;
  return <SurveyResults status="ready" data={state} />;
}

export function ResultsPage(props: Props) {
  const { id } = useParams<'id'>();
  return <ResultsView key={JSON.stringify([id, props.userId])} id={id!} {...props} />;
}
