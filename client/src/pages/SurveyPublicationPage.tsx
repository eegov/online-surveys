import { Link, useParams } from 'react-router';
import { SurveyPublicationSection } from '../components/SurveyPublicationSection';
import styles from './SurveyPublicationPage.module.css';

interface SurveyPublicationPageProps {
  onExpired: () => void;
  onAccessLost?: () => void;
}

export function SurveyPublicationPage({ onExpired, onAccessLost }: SurveyPublicationPageProps) {
  const { id } = useParams();

  return (
    <section className={styles.page}>
      <h1>Управление публикацией опроса</h1>
      {id ? (
        <SurveyPublicationSection
          key={id}
          surveyId={id}
          onExpired={onExpired}
          onAccessLost={onAccessLost}
        />
      ) : (
        <p role="alert">Опрос не найден.</p>
      )}
      <Link className={styles.back} to="/surveys">
        К списку опросов
      </Link>
    </section>
  );
}
