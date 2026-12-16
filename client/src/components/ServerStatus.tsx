import { useEffect, useState } from 'react';
import { fetchHealth, type HealthStatus } from '../api/health';

/** Показывает, отвечает ли сервер и видит ли он базу данных. */
export function ServerStatus() {
  const [status, setStatus] = useState<HealthStatus['status'] | 'loading'>('loading');

  useEffect(() => {
    let cancelled = false;
    fetchHealth()
      .then((health) => {
        if (!cancelled) setStatus(health.status);
      })
      .catch(() => {
        if (!cancelled) setStatus('DOWN');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (status === 'loading') {
    return <p className="status">Проверяем сервер…</p>;
  }
  return status === 'UP' ? (
    <p className="status status-up">Допустим.</p>
  ) : (
    <p className="status status-down" role="alert">
      Не допустим
    </p>
  );
}
