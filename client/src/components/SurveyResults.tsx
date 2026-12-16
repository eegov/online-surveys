import styles from './SurveyResults.module.css';

type DistributionRow = {
  text: string;
  count: number;
  // Проценты от 0 до 100 приходят с сервера вместе с основанием расчёта.
  percentage: number;
} & ({ kind: 'OPTION'; optionId: number | string } | { kind: 'OTHER' | 'SKIPPED'; optionId: null });

interface ChoiceResult {
  type: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE';
  percentageBase: 'SUBMISSIONS' | 'ANSWERS';
  distribution: readonly DistributionRow[];
  otherAnswers?: readonly string[];
}

type QuestionResult = { id: number | string; text: string } & (
  ChoiceResult | { type: 'TEXT'; answers: readonly string[] }
);

/** Показатели охвата без тестовых прохождений. Без прохождений среднее и доля повторных равны null. */
export interface SurveyReach {
  uniqueRespondents: number;
  averagePerRespondent: number | null;
  repeatPercentage: number | null;
  // В открытом режиме респондент определяется меткой браузера, поэтому число респондентов оценивается сверху.
  respondentsEstimated: boolean;
}

export interface SurveyResultsData {
  title: string;
  completedCount: number;
  reach: SurveyReach;
  questions: readonly QuestionResult[];
}

export type SurveyResultsProps =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'error'; onRetry: () => void }
  | { status: 'ready'; data: SurveyResultsData };

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 20 });
const plurals = new Intl.PluralRules('ru-RU');

function quantity(value: number, one: string, few: string, many: string) {
  const form = plurals.select(value);
  return number.format(value) + ' ' + (form === 'one' ? one : form === 'few' ? few : many);
}

function decimal(value: number | null) {
  return value === null ? '—' : number.format(value);
}

function TextAnswers({ answers }: { answers: readonly string[] }) {
  if (!answers.length) return <p>На этот вопрос пока нет ответов.</p>;
  return (
    <ul className={styles.answers}>
      {answers.map((answer, index) => (
        <li key={index}>
          {answer.length > 300 ? (
            <details>
              <summary>
                <span className={styles.preview}>
                  {answer.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '')}…
                </span>
                <span className={styles.expand}>Показать полностью</span>
                <span className={styles.collapse}>Свернуть</span>
              </summary>
              {answer}
            </details>
          ) : (
            answer
          )}
        </li>
      ))}
    </ul>
  );
}

function Distribution({ result }: { result: ChoiceResult }) {
  const { distribution, percentageBase, otherAnswers } = result;
  return (
    <>
      {distribution.length > 0 && (
        <>
          <p className={styles.basis}>
            {percentageBase === 'SUBMISSIONS'
              ? 'Доля от числа прохождений'
              : 'Доля от числа ответов'}
          </p>
          <dl className={styles.chart}>
            {distribution.map(({ text, count, percentage, kind, optionId }) => (
              <div key={optionId ?? kind} className={styles.row}>
                <dt>{text}</dt>
                <dd className={styles.values}>
                  <span>
                    {kind === 'SKIPPED'
                      ? quantity(count, 'пропуск', 'пропуска', 'пропусков')
                      : quantity(count, 'ответ', 'ответа', 'ответов')}
                  </span>
                  <strong>{number.format(percentage)}&nbsp;%</strong>
                </dd>
                <dd className={styles.track} aria-hidden="true">
                  <div style={{ width: percentage + '%' }} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {otherAnswers?.length ? (
        <>
          <h3>Ответы в поле «Другое»</h3>
          <TextAnswers answers={otherAnswers} />
        </>
      ) : null}
      {!distribution.length && !otherAnswers?.length && <p>На этот вопрос пока нет ответов.</p>}
    </>
  );
}

function Reach({ completed, reach }: { completed: number; reach: SurveyReach }) {
  return (
    <section className={styles.reach} aria-label="Показатели охвата">
      <p>
        Завершённых прохождений: <strong>{number.format(completed)}</strong>
      </p>
      <p>
        Уникальных респондентов: <strong>{number.format(reach.uniqueRespondents)}</strong>
      </p>
      <p>
        Среднее число прохождений на одного респондента:{' '}
        <strong>{decimal(reach.averagePerRespondent)}</strong>
      </p>
      <p>
        Доля повторных прохождений: <strong>{decimal(reach.repeatPercentage)}&nbsp;%</strong>
      </p>
      {reach.respondentsEstimated && (
        <p className={styles.basis}>
          Число респондентов в открытом опросе показано как оценка сверху. После очистки cookie или
          смены браузера один человек может учитываться повторно.
        </p>
      )}
    </section>
  );
}

function Results({ data }: { data: SurveyResultsData }) {
  return (
    <>
      <h1>Результаты опроса «{data.title}»</h1>
      {data.completedCount === 0 ? (
        <p role="status">Этот опрос пока никто не прошёл.</p>
      ) : (
        <>
          <Reach completed={data.completedCount} reach={data.reach} />
          {data.questions.map((result, index) => (
            <section key={result.id} className={styles.question}>
              <h2>
                {index + 1}. {result.text}
              </h2>
              {result.type === 'TEXT' ? (
                <TextAnswers answers={result.answers} />
              ) : (
                <Distribution result={result} />
              )}
            </section>
          ))}
        </>
      )}
    </>
  );
}

export function SurveyResults(props: SurveyResultsProps) {
  return (
    <section className={styles.results} aria-label="Результаты опроса">
      {props.status === 'ready' && <Results data={props.data} />}
      {props.status === 'loading' && <p role="status">Загружаем результаты…</p>}
      {props.status === 'forbidden' && <p role="alert">Нет доступа к результатам опроса.</p>}
      {props.status === 'error' && (
        <>
          <p role="alert">Не удалось загрузить результаты опроса.</p>
          <button type="button" onClick={props.onRetry}>
            Попробовать ещё раз
          </button>
        </>
      )}
    </section>
  );
}
