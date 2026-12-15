import { useCallback, useEffect, useRef, useState } from 'react';
import { currentUser, type User } from './api/auth';

export type Session =
  | { kind: 'checking' }
  | { kind: 'error' }
  | { kind: 'guest' }
  | { kind: 'authenticated'; user: User };

export function useSession() {
  const [session, setSession] = useState<Session>({ kind: 'checking' });
  const recheckRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (session.kind !== 'checking') return;
    const controller = new AbortController();
    currentUser(controller.signal)
      .then((user) => {
        if (controller.signal.aborted) return;
        setSession(user ? { kind: 'authenticated', user } : { kind: 'guest' });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSession({ kind: 'error' });
      });
    return () => controller.abort();
  }, [session]);

  useEffect(() => () => recheckRef.current?.abort(), []);

  const checkSession = useCallback(() => {
    recheckRef.current?.abort();
    recheckRef.current = null;
    setSession({ kind: 'checking' });
  }, []);

  const onLogout = useCallback(() => {
    recheckRef.current?.abort();
    recheckRef.current = null;
    setSession({ kind: 'guest' });
  }, []);

  const recheckSession = useCallback(() => {
    recheckRef.current?.abort();
    const controller = new AbortController();
    recheckRef.current = controller;
    currentUser(controller.signal)
      .then((user) => {
        if (controller.signal.aborted) return;
        if (!user) {
          setSession({ kind: 'guest' });
          return;
        }
        setSession((prev) =>
          prev.kind === 'authenticated' &&
          prev.user.id === user.id &&
          prev.user.email === user.email
            ? prev
            : { kind: 'authenticated', user },
        );
      })
      .catch(() => {
        // Не сбрасываем текущую ошибку экрана при сетевом сбое фоновой перепроверки.
      });
  }, []);

  const authenticated = session.kind === 'authenticated';
  useEffect(() => {
    if (!authenticated) return;
    const onReturn = () => {
      if (document.visibilityState !== 'hidden') recheckSession();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [authenticated, recheckSession]);

  return { session, checkSession, onLogout, recheckSession };
}
