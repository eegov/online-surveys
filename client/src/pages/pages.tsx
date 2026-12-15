import { ServerStatus } from '../components/ServerStatus';

export function HomePage() {
  return (
    <section>
      <h1>Онлайн-опросы</h1>
      <p>Создавайте опросы, публикуйте их по ссылке и смотрите результаты.</p>
      <ServerStatus />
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
