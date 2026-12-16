import { Link, useOutletContext } from 'react-router';
import type { Session } from '../useSession';
import { ServerStatus } from '../components/ServerStatus';

export function HomePage() {
  const session = useOutletContext<Session['kind']>();
  return (
    <section>
      <h1>Онлайн-опросы</h1>
      <p>Создавайте опросы, публикуйте их по ссылке и смотрите результаты.</p>
      <ServerStatus />
      {session === 'guest' && <Link to="/login">Войти</Link>}
      {session === 'authenticated' && <Link to="/surveys">Мои опросы</Link>}
    </section>
  );
}

export function NotFoundPage() {
  return (
    <section>
      <h1>Страница не найдена</h1>
    </section>
  );
}
