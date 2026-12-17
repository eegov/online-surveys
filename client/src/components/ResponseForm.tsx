import { useId, useRef, useState, type SubmitEvent } from 'react';
import {
  answerLimit,
  emptyAnswer,
  readAnswer,
  type DraftAnswer,
  type ResponseAnswer,
  type ResponseQuestion,
  type ResponseSurvey,
} from './response';
import styles from './ResponseForm.module.css';

interface FieldProps {
  question: ResponseQuestion;
  value: DraftAnswer;
  change: (value: DraftAnswer) => void;
}

function AnswerText({ question, value, change }: FieldProps) {
  const hint = useId();
  const [rejected, setRejected] = useState(false);
  const other = question.type !== 'TEXT';
  return (
    <>
      <textarea
        rows={other ? 2 : 4}
        aria-label={other ? 'Ваш вариант' : 'Ваш ответ'}
        aria-describedby={hint}
        required={other || question.required}
        maxLength={answerLimit}
        value={value.text}
        onPaste={(event) => {
          const field = event.currentTarget;
          const available =
            answerLimit - field.value.length + field.selectionEnd - field.selectionStart;
          const text = event.clipboardData.getData('text/plain');
          // Не передаём огромную строку в разметку textarea. CRLF занимает один символ в поле.
          const tooLong =
            text.length > available * 2 || text.replaceAll('\r\n', '\n').length > available;
          if (tooLong) event.preventDefault();
          setRejected(tooLong);
        }}
        onChange={(event) => {
          const text = event.target.value;
          setRejected(text.length > answerLimit);
          if (text.length <= answerLimit) change({ ...value, text });
        }}
      />
      <div id={hint} className={styles.counter}>
        {rejected && (
          <span role="alert" className={styles.error}>
            Текст не вставлен. Сократите его и попробуйте снова.
          </span>
        )}
        <span>
          {value.text.length} из {answerLimit} символов
        </span>
      </div>
    </>
  );
}

type ChoiceFieldProps = FieldProps & { question: Exclude<ResponseQuestion, { type: 'TEXT' }> };

function Choices({ question, value, change }: ChoiceFieldProps) {
  const name = useId();
  const single = question.type === 'SINGLE_CHOICE';
  const type = single ? 'radio' : 'checkbox';
  function toggle(id: number, checked: boolean) {
    const optionIds = checked
      ? [...value.optionIds, id]
      : value.optionIds.filter((key) => key !== id);
    change(single ? { ...value, optionIds: [id], other: false } : { ...value, optionIds });
  }
  return (
    <>
      {question.options.map(({ id, text }) => (
        <label key={id} className={styles.choice}>
          <input
            type={type}
            name={name}
            checked={value.optionIds.includes(id)}
            onChange={(event) => toggle(id, event.target.checked)}
          />
          {text}
        </label>
      ))}
      {question.allowOther && (
        <>
          <label className={styles.choice}>
            <input
              type={type}
              name={name}
              checked={value.other}
              onChange={(event) =>
                change({
                  ...value,
                  other: event.target.checked,
                  optionIds: single ? [] : value.optionIds,
                })
              }
            />
            Другое
          </label>
          {value.other && <AnswerText question={question} value={value} change={change} />}
        </>
      )}
      {single && !question.required && (value.other || value.optionIds.length > 0) && (
        <button
          type="button"
          className={styles.clear}
          onClick={(event) => {
            event.currentTarget.closest('fieldset')?.querySelector('input')?.focus();
            change(emptyAnswer);
          }}
        >
          Снять выбор
        </button>
      )}
    </>
  );
}

function ResponseField({
  question,
  value,
  change,
  index,
  error,
}: FieldProps & { index: number; error: string }) {
  const message = useId();
  const hint = useId();
  return (
    <fieldset
      data-question={question.id}
      aria-invalid={Boolean(error)}
      aria-describedby={error ? hint + ' ' + message : hint}
    >
      <legend>
        {index + 1}. {question.text}
      </legend>
      <div className={styles.hint} id={hint}>
        {question.required ? 'Обязательный вопрос' : 'Можно пропустить'}
        {question.type === 'MULTIPLE_CHOICE' && '. Выберите один или несколько вариантов'}
      </div>
      {question.type === 'TEXT' ? (
        <AnswerText question={question} value={value} change={change} />
      ) : (
        <Choices question={question} value={value} change={change} />
      )}
      {error && (
        <p className={styles.error} id={message} role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}

interface ResponseFormProps {
  test?: boolean;
  survey: ResponseSurvey;
  // Обработчик завершается успешно только после подтверждения сохранения.
  onSubmit: (answers: ResponseAnswer[]) => Promise<void>;
}

function Questionnaire({ survey, onSubmit, test }: ResponseFormProps) {
  const [draft, setDraft] = useState<Record<number, DraftAnswer>>({});
  const [validate, setValidate] = useState(false);
  const [state, setState] = useState<'editing' | 'pending' | 'failed' | 'sent'>('editing');
  const locked = useRef(false);
  const answers = survey.questions.map((question) =>
    readAnswer(question, draft[question.id] ?? emptyAnswer),
  );
  const pending = state === 'pending';

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    setValidate(true);
    const invalid = answers.findIndex((answer) => answer.error);
    if (invalid >= 0) {
      const field = event.currentTarget.querySelectorAll('[data-question]')[invalid];
      (field.querySelector('textarea') ?? field.querySelector('input'))?.focus();
      return;
    }
    locked.current = true;
    setState('pending');
    try {
      await onSubmit(answers.flatMap((answer) => answer.values));
      setState('sent');
    } catch {
      locked.current = false;
      setState('failed');
    }
  }

  if (state === 'sent')
    return (
      <p role="status" tabIndex={-1} ref={(node) => node?.focus()}>
        {test ? 'Тест завершён. Ответы не вошли в статистику.' : 'Спасибо! Ваши ответы приняты.'}
      </p>
    );
  if (survey.questions.length === 0) return <p role="status">В опросе пока нет вопросов.</p>;
  return (
    <form noValidate onSubmit={submit}>
      {test && (
        <p className={styles.hint}>
          Вы автор опроса. Ваши ответы не попадут в статистику и не израсходуют попытку.
        </p>
      )}
      {survey.description && <p className={styles.description}>{survey.description}</p>}
      <fieldset disabled={pending || state === 'failed'} className={styles.questions}>
        {survey.questions.map((question, index) => (
          <ResponseField
            key={question.id}
            index={index}
            question={question}
            error={validate ? answers[index].error : ''}
            value={draft[question.id] ?? emptyAnswer}
            change={(value) => {
              setDraft({ ...draft, [question.id]: value });
              setState('editing');
            }}
          />
        ))}
      </fieldset>
      {state === 'failed' && (
        <p role="alert" className={styles.error}>
          Не удалось подтвердить отправку. Ответы остались в форме. Попробуйте ещё раз.
        </p>
      )}
      <button type="submit" className={styles.send} disabled={pending} aria-live="polite">
        {pending ? 'Отправляем…' : state === 'failed' ? 'Повторить отправку' : 'Отправить ответы'}
      </button>
    </form>
  );
}

export function ResponseForm(props: ResponseFormProps) {
  return (
    <section className={styles.form}>
      <h1>{props.survey.title}</h1>
      <Questionnaire key={props.survey.id} {...props} />
    </section>
  );
}
