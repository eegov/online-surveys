import { useState, type SubmitEvent } from 'react';
import { Link } from 'react-router';
import { authMessage, login, register } from '../api/auth';
import styles from './AuthPage.module.css';

type Props = { mode: 'register' } | { mode: 'login'; onLogin: () => void; loginFailed?: boolean };

type Errors = { email?: string; password?: string; form?: string };

function formErrors(message: string): Errors {
  const errors: Errors = {};
  for (const part of message.replace(/\.$/, '').split('; ')) {
    if (part.startsWith('Пароль слишком длинный')) {
      errors.password = 'Сократите пароль до 36 букв кириллицы или 72 латинских.';
    } else if (part.startsWith('Пароль должен содержать')) {
      errors.password ??= 'Введите от 8 до 72 символов.';
    } else if (part === 'Укажите пароль') {
      errors.password = part;
    } else if (
      /^(Укажите логин|Логин должен|Уберите управляющие|Этот логин|Укажите email|Некорректный email|Email должен|Пользователь с таким email|Почта уже занята)/.test(
        part,
      )
    ) {
      errors.email ??= part;
    } else {
      return { form: message };
    }
  }
  return errors;
}

function FieldError({ id, message }: { id: string; message?: string }) {
  return (
    <div className={styles.feedback}>
      {message && (
        <span id={id} role="alert" className="status-down">
          {message}
        </span>
      )}
    </div>
  );
}

function CredentialsFields({
  signingUp,
  pending,
  errors,
}: {
  signingUp: boolean;
  pending: boolean;
  errors: Errors;
}) {
  return (
    <>
      <label htmlFor="email">Логин</label>
      <input
        id="email"
        name="email"
        type="text"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={!!errors.email}
        aria-errormessage={errors.email ? 'email-error' : undefined}
        aria-describedby={errors.form ? 'form-error' : undefined}
        required
        readOnly={pending}
      />
      <FieldError id="email-error" message={errors.email} />
      <label htmlFor="password">Пароль</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete={signingUp ? 'new-password' : 'current-password'}
        aria-invalid={!!errors.password}
        aria-errormessage={errors.password ? 'password-error' : undefined}
        aria-describedby={errors.form ? 'form-error' : undefined}
        required
        readOnly={pending}
      />
      <FieldError
        id={errors.form ? 'form-error' : 'password-error'}
        message={errors.password ?? errors.form}
      />
    </>
  );
}
export function AuthPage(props: Props) {
  const signingUp = props.mode === 'register';
  const [registered, setRegistered] = useState(false);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<Errors>({
    form:
      props.mode === 'login' && props.loginFailed
        ? 'Не удалось подтвердить вход. Разрешите cookie и войдите снова.'
        : '',
  });

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const credentials = {
      email: String(data.get('email')).trim(),
      password: String(data.get('password')),
    };
    setErrors({});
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
      setErrors(formErrors(authMessage(e)));
    } finally {
      setPending(false);
    }
  }

  if (registered) {
    return (
      <section className="auth">
        <h1>Аккаунт создан</h1>
        <p role="status">Теперь войдите в аккаунт.</p>
        <Link to="/login">Войти</Link>
      </section>
    );
  }

  return (
    <section className="auth">
      <h1>{signingUp ? 'Регистрация' : 'Вход'}</h1>
      <form
        className={styles.form}
        onSubmit={submit}
        aria-busy={pending}
        onChange={(event) => {
          if (!(event.target instanceof HTMLInputElement)) return;
          const field = event.target.name;
          setErrors((previous) => ({ ...previous, [field]: undefined, form: undefined }));
        }}
      >
        <CredentialsFields signingUp={signingUp} pending={pending} errors={errors} />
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
