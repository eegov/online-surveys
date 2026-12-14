import { useEffect, useState } from 'react';
import { currentUser, type User } from './api/auth';

export type Session =
  | { kind: 'checking'; afterLogin?: boolean }
  | { kind: 'error' }
  | { kind: 'guest'; loginFailed?: boolean }
  | { kind: 'authenticated'; user: User };

export function useSession() {
  const [session, setSession] = useState<Session>({ kind: 'checking' });

  useEffect(() => {
    if (session.kind !== 'checking') return;
    const controller = new AbortController();
    currentUser(controller.signal)
      .then((user) => {
        if (controller.signal.aborted) return;
        setSession(
          user
            ? { kind: 'authenticated', user }
            : { kind: 'guest', loginFailed: session.afterLogin },
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setSession({ kind: 'error' });
      });
    return () => controller.abort();
  }, [session]);

  return {
    session,
    retry: () => setSession({ kind: 'checking' }),
    onLogin: () => setSession({ kind: 'checking', afterLogin: true }),
    onLogout: () => setSession({ kind: 'guest' }),
  };
}
