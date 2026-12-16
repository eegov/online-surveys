import { useId, useState } from 'react';
import { Link } from 'react-router';
import { statusNames, type SurveySummary } from '../api/surveys';
import styles from './SurveyList.module.css';

export type { SurveySummary } from '../api/surveys';

interface Props {
  /** Загруженные опросы текущего автора. Доступ и число завершённых прохождений определяет сервер. */
  surveys: readonly SurveySummary[];
}

export function SurveyList({ surveys }: Props) {
  if (surveys.length === 0) {
    return (
      <p role="status">У вас пока нет опросов. Когда вы создадите опрос, он появится здесь.</p>
    );
  }
  return <FilteredSurveys surveys={surveys} />;
}

function FilteredSurveys({ surveys }: Props) {
  const filterId = useId();
  const [status, setStatus] = useState('');
  const visible = status ? surveys.filter((survey) => survey.status === status) : surveys;

  return (
    <div className={styles.list}>
      <div className={styles.toolbar}>
        <label htmlFor={filterId}>Состояние опроса</label>
        <select id={filterId} value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">Все состояния</option>
          {Object.entries(statusNames).map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
        <p role="status">
          {visible.length ? (
            <>
              Показано {visible.length} из {surveys.length}
            </>
          ) : (
            'Нет опросов с таким состоянием. Выберите «Все состояния», чтобы увидеть весь список.'
          )}
        </p>
      </div>
      {visible.length > 0 && (
        <table aria-label="Опросы автора">
          <thead>
            <tr>
              <th scope="col">Название</th>
              <th scope="col">Состояние</th>
              <th scope="col" className={styles.count}>
                Завершённые прохождения
              </th>
              <th scope="col">Действия</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((survey) => (
              <tr key={survey.id}>
                <th scope="row">
                  <Link to={'/surveys/' + survey.id + '/edit'}>{survey.title}</Link>
                </th>
                <td>
                  {survey.status === 'DRAFT' ? (
                    statusNames[survey.status]
                  ) : (
                    <Link to={'/surveys/' + survey.id + '/publication'}>
                      {statusNames[survey.status]}
                    </Link>
                  )}
                </td>
                <td className={styles.count}>
                  <span aria-hidden="true">Завершённые прохождения</span>
                  {survey.completedCount}
                </td>
                <td>
                  <Link
                    className={styles.results}
                    to={'/surveys/' + survey.id + '/results'}
                    aria-label={'Результаты опроса «' + survey.title + '»'}
                  >
                    Результаты
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
