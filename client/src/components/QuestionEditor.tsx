import { useId, useState, type ChangeEvent } from 'react';
import { OrderedList } from './OrderedList';
import styles from './QuestionEditor.module.css';

export interface AnswerOption {
  id: number | string;
  text: string;
}

interface QuestionBase {
  id: number | string;
  text: string;
  required: boolean;
}

export interface ChoiceQuestion extends QuestionBase {
  type: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE';
  options: readonly AnswerOption[];
  allowOther: boolean;
}

export type EditorQuestion =
  ChoiceQuestion | (QuestionBase & { type: 'TEXT'; options?: never; allowOther?: never });

interface QuestionEditorProps {
  // Родитель передаёт вопросы и варианты в порядке показа и сохраняет новый порядок.
  questions: readonly EditorQuestion[];
  onChange: (questions: EditorQuestion[]) => void;
  disabled?: boolean;
}

function createOption(): AnswerOption {
  return { id: crypto.randomUUID(), text: '' };
}

function createQuestion(): ChoiceQuestion {
  return {
    id: crypto.randomUUID(),
    type: 'SINGLE_CHOICE',
    text: '',
    options: [createOption(), createOption()],
    allowOther: false,
    required: false,
  };
}

function isJavaWhitespace(character: string) {
  const code = character.charCodeAt(0);
  if ((code >= 9 && code <= 13) || (code >= 28 && code <= 31)) return true;
  return /\p{Z}/u.test(character) && !'\u00a0\u2007\u202f'.includes(character);
}

function textError(value: string, isQuestion: boolean) {
  const limit = isQuestion ? 1000 : 500;
  let length = 0;
  let spaces = 0;
  for (const character of value) {
    if (isJavaWhitespace(character)) {
      if (length > 0) spaces++;
      continue;
    }
    length += spaces + 1;
    spaces = 0;
    if (length > limit) return 'Сократите текст до ' + limit + ' символов.';
  }
  if (length > 0) return '';
  return isQuestion ? 'Введите текст вопроса.' : 'Введите текст варианта ответа.';
}

function EditorText({
  value,
  change,
  optionLabel,
}: {
  value: string;
  change: (value: string) => void;
  optionLabel?: string;
}) {
  const id = useId();
  const [checked, setChecked] = useState(false);
  const error = textError(value, optionLabel === undefined);
  const showError = checked && !!error;
  const props = {
    value,
    required: true,
    ref: (field: HTMLInputElement | HTMLTextAreaElement | null) => field?.setCustomValidity(error),
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      change(event.target.value),
    onInvalid: () => setChecked(true),
    'aria-invalid': showError || undefined,
    'aria-describedby': showError ? id : undefined,
  };
  return (
    <div className={styles.textField}>
      {optionLabel === undefined ? (
        <label>
          Текст вопроса
          <textarea {...props} rows={2} />
        </label>
      ) : (
        <input {...props} aria-label={optionLabel} />
      )}
      {showError && (
        <span id={id} className={styles.error}>
          {error}
        </span>
      )}
    </div>
  );
}

function QuestionFields({
  question,
  update,
  disabled,
}: {
  disabled: boolean;
  question: EditorQuestion;
  update: (question: EditorQuestion) => void;
}) {
  function changeType(type: string) {
    const { options, allowOther, ...base } = question;
    if (type === 'TEXT') {
      if (
        (allowOther || options?.some((option) => option.text.length > 0)) &&
        !window.confirm(
          'Варианты ответа и настройка «Другое» будут удалены. Перейти к текстовому ответу?',
        )
      )
        return;
      update({ ...base, type });
    } else if (type === 'SINGLE_CHOICE' || type === 'MULTIPLE_CHOICE') {
      update({
        ...base,
        type,
        options: options ?? [createOption(), createOption()],
        allowOther: allowOther ?? false,
      });
    }
  }

  return (
    <>
      <div className={styles.fields}>
        <EditorText value={question.text} change={(text) => update({ ...question, text })} />
        <label>
          Тип ответа
          <select value={question.type} onChange={(event) => changeType(event.target.value)}>
            <option value="SINGLE_CHOICE">Один вариант</option>
            <option value="MULTIPLE_CHOICE">Несколько вариантов</option>
            <option value="TEXT">Свободный текст</option>
          </select>
        </label>
      </div>
      <label className={styles.other}>
        <input
          type="checkbox"
          checked={question.required}
          disabled={disabled}
          onChange={(event) => update({ ...question, required: event.target.checked })}
        />
        Обязательный вопрос
      </label>
      {question.type !== 'TEXT' && (
        <ChoiceOptions question={question} update={update} disabled={disabled} />
      )}
    </>
  );
}

function ChoiceOptions({
  question,
  update,
  disabled,
}: {
  disabled: boolean;
  question: ChoiceQuestion;
  update: (question: ChoiceQuestion) => void;
}) {
  return (
    <>
      {question.options.length === 0 && <p role="alert">Добавьте хотя бы один вариант ответа.</p>}
      <OrderedList
        kind="Вариант"
        items={question.options}
        create={createOption}
        disabled={disabled}
        onChange={(options) => update({ ...question, options })}
      >
        {(option, change, label) => (
          <EditorText
            optionLabel={label}
            value={option.text}
            change={(text) => change({ ...option, text })}
          />
        )}
      </OrderedList>
      <label className={styles.other}>
        <input
          type="checkbox"
          checked={question.allowOther}
          disabled={disabled}
          onChange={(event) => update({ ...question, allowOther: event.target.checked })}
        />
        Разрешить свой ответ «Другое»
      </label>
    </>
  );
}

export function QuestionEditor({ questions, onChange, disabled = false }: QuestionEditorProps) {
  // При повторном открытии не переносим в TEXT варианты из старых данных.
  const items = questions.map((question) => {
    if (question.type !== 'TEXT') return question;
    const textQuestion = { ...question };
    delete textQuestion.options;
    delete textQuestion.allowOther;
    return textQuestion;
  });
  return (
    <div className={styles.editor}>
      <OrderedList
        kind="Вопрос"
        items={items}
        disabled={disabled}
        create={createQuestion}
        onChange={onChange}
      >
        {(question, update) => (
          <QuestionFields question={question} update={update} disabled={disabled} />
        )}
      </OrderedList>
    </div>
  );
}
