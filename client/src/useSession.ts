import { useEffect, useState } from 'react';
import { currentUser, type User } from './api/auth';

export type Session =
  | { kind: 'checking' }
  | { kind: 'error' }
  | { kind: 'guest' }
  | { kind: 'authenticated'; user: User };

export function useSession() {
  const [session, setSession] = useState<Session>({ kind: 'checking' });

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

  return {
    session,
    checkSession: () => setSession({ kind: 'checking' }),
    onLogout: () => setSession({ kind: 'guest' }),
  };
}
