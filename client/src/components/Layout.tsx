import { useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { authMessage, logout } from '../api/auth';
import type { Session } from '../useSession';
import { ThemeToggle } from './ThemeToggle';

interface Props {
  session: Session;
  retry: () => void;
  recheck: () => void;
  onLogout: () => void;
}

function SessionNotice({ session, retry, recheck }: Omit<Props, 'onLogout'>) {
  const account =
    session.kind === 'authenticated' || session.kind === 'guest' ? session.account : undefined;
  if (session.kind === 'checking' || account === 'pending') {
    return <p role="status">Проверяем сессию…</p>;
  }
  if (session.kind !== 'error' && account !== 'failed') return null;
  return (
    <div>
      <p role="alert" className="status-down">
        Не удалось проверить сессию.
      </p>
      <button type="button" onClick={account === 'failed' ? recheck : retry}>
        Повторить проверку
      </button>
    </div>
  );
}

export function Layout({ session, retry, recheck, onLogout }: Props) {
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState('');
  // Пока аккаунт не подтверждён, страница смонтирована, но скрыта и недоступна для действий.
  const unconfirmed =
    (session.kind === 'authenticated' || session.kind === 'guest') && session.account !== undefined;
  const confirmed = session.kind === 'authenticated' && !unconfirmed;

  async function signOut() {
    setLeaving(true);
    setError('');
    try {
      await logout();
      onLogout();
    } catch (e) {
      setError(authMessage(e));
    } finally {
      setLeaving(false);
    }
  }

  return (
    <div className="layout">
      <header className="header">
        <span className="logo">Опросы</span>
        <nav className="nav">
          <NavLink to="/">Главная</NavLink>
          {session.kind === 'guest' && <NavLink to="/login">Вход</NavLink>}
          {confirmed && (
            <>
              <NavLink to="/surveys" end>
                Мои опросы
              </NavLink>
              <NavLink to="/surveys/new">Создать опрос</NavLink>
            </>
          )}
        </nav>
        {confirmed && (
          <div className="account">
            <span>{session.user.login}</span>
            <button type="button" onClick={signOut} disabled={leaving}>
              {leaving ? 'Выходим…' : 'Выйти'}
            </button>
          </div>
        )}
        <ThemeToggle />
      </header>
      <main className="content">
        <div hidden={unconfirmed} inert={unconfirmed}>
          <Outlet context={session.kind} />
        </div>
        <SessionNotice session={session} retry={retry} recheck={recheck} />
        {error && (
          <p role="alert" className="status-down">
            Не удалось выйти. {error}
          </p>
        )}
      </main>
    </div>
  );
}
