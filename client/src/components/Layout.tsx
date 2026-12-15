import { useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { authMessage, logout } from '../api/auth';
import type { Session } from '../useSession';

interface Props {
  session: Session;
  retry: () => void;
  onLogout: () => void;
}

export function Layout({ session, retry, onLogout }: Props) {
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState('');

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
          {session.kind === 'authenticated' && (
            <>
              <NavLink to="/surveys" end>
                Мои опросы
              </NavLink>
              <NavLink to="/surveys/new">Создать опрос</NavLink>
            </>
          )}
        </nav>
        {session.kind === 'authenticated' && (
          <div className="account">
            <span>{session.user.email}</span>
            <button type="button" onClick={signOut} disabled={leaving}>
              {leaving ? 'Выходим…' : 'Выйти'}
            </button>
          </div>
        )}
      </header>
      <main className="content">
        <Outlet />
        {session.kind === 'checking' && <p role="status">Проверяем сессию…</p>}
        {session.kind === 'error' && (
          <div>
            <p role="alert" className="status-down">
              Не удалось проверить сессию.
            </p>
            <button type="button" onClick={retry}>
              Повторить проверку
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="status-down">
            Не удалось выйти. {error}
          </p>
        )}
      </main>
    </div>
  );
}
