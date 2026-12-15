import { useRef } from 'react';
import { Link, useParams } from 'react-router';
import { SurveyPublicationSection } from '../components/SurveyPublicationSection';
import styles from './SurveyPublicationPage.module.css';

interface SurveyPublicationPageProps {
  onExpired: () => void;
  onAccessLost?: () => void;
}

export function SurveyPublicationPage({ onExpired, onAccessLost }: SurveyPublicationPageProps) {
  const { id } = useParams();
  const loadedId = useRef<string | undefined>(undefined);

  return (
    <section className={styles.page}>
      <h1>Управление публикацией опроса</h1>
      {id ? (
        <SurveyPublicationSection
          key={id}
          surveyId={id}
          onExpired={onExpired}
          onPublicationChange={(publication) => {
            if (publication) loadedId.current = id;
          }}
          onAccessLost={() => {
            // До первого успешного GET на отдельной странице ещё нет данных автора.
            if (loadedId.current === id) onAccessLost?.();
          }}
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
