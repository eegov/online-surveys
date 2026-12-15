import { useState, type SubmitEvent } from 'react';
import { Link } from 'react-router';
import { authMessage, login, register } from '../api/auth';

type Props = { mode: 'register' } | { mode: 'login'; onLogin: () => void; loginFailed?: boolean };

function CredentialsFields({ signingUp, pending }: { signingUp: boolean; pending: boolean }) {
  return (
    <>
      <label htmlFor="email">Электронная почта</label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="username"
        required
        readOnly={pending}
      />
      <label htmlFor="password">Пароль</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete={signingUp ? 'new-password' : 'current-password'}
        required
        readOnly={pending}
      />
    </>
  );
}

export function AuthPage(props: Props) {
  const signingUp = props.mode === 'register';
  const [registered, setRegistered] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(
    props.mode === 'login' && props.loginFailed
      ? 'Не удалось подтвердить вход. Разрешите cookie и войдите снова.'
      : '',
  );

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const credentials = {
      email: String(data.get('email')).trim(),
      password: String(data.get('password')),
    };
    setError('');
    setPending(true);
    try {
      if (props.mode === 'register') {
        await register(credentials);
        setRegistered(true);
      } else {
        await login(credentials);
        props.onLogin();
      }
    } catch (e) {
      setError(authMessage(e));
    } finally {
      setPending(false);
    }
  }

  if (registered) {
    return (
      <section className="auth">
        <h1>Аккаунт создан</h1>
        <p role="status">Войдите с почтой и паролем, которые указали при регистрации.</p>
        <Link to="/login">Войти</Link>
      </section>
    );
  }

  return (
    <section className="auth">
      <h1>{signingUp ? 'Регистрация' : 'Вход'}</h1>
      <form onSubmit={submit} aria-busy={pending}>
        <CredentialsFields signingUp={signingUp} pending={pending} />
        {error && (
          <p className="status-down" role="alert">
            {error}
          </p>
        )}
        <button disabled={pending}>
          {pending ? 'Отправляем…' : signingUp ? 'Зарегистрироваться' : 'Войти'}
        </button>
      </form>
      {signingUp ? (
        <p>
          Уже есть аккаунт? <Link to="/login">Войти</Link>
        </p>
      ) : (
        <p>
          Нет аккаунта? <Link to="/register">Зарегистрироваться</Link>
        </p>
      )}
    </section>
  );
}
