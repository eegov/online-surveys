import { useId, useState, type ChangeEvent } from 'react';
import { OrderedList } from './OrderedList';
import styles from './QuestionEditor.module.css';

export interface AnswerOption {
  id: number | string;
  text: string;
}

export interface ChoiceQuestion {
  id: number | string;
  text: string;
  type: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE';
  options: readonly AnswerOption[];
}

interface QuestionEditorProps {
  // Родитель передаёт вопросы и варианты в порядке показа и сохраняет новый порядок.
  questions: readonly ChoiceQuestion[];
  onChange: (questions: ChoiceQuestion[]) => void;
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
  question: ChoiceQuestion;
  update: (question: ChoiceQuestion) => void;
  disabled: boolean;
}) {
  return (
    <>
      <div className={styles.fields}>
        <EditorText value={question.text} change={(text) => update({ ...question, text })} />
        <label>
          Тип ответа
          <select
            value={question.type}
            onChange={(event) =>
              update({
                ...question,
                type:
                  event.target.value === 'MULTIPLE_CHOICE' ? 'MULTIPLE_CHOICE' : 'SINGLE_CHOICE',
              })
            }
          >
            <option value="SINGLE_CHOICE">Один вариант</option>
            <option value="MULTIPLE_CHOICE">Несколько вариантов</option>
          </select>
        </label>
      </div>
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
    </>
  );
}

export function QuestionEditor({ questions, onChange, disabled = false }: QuestionEditorProps) {
  return (
    <div className={styles.editor}>
      <OrderedList
        kind="Вопрос"
        items={questions}
        create={createQuestion}
        disabled={disabled}
        onChange={onChange}
      >
        {(question, update) => (
          <QuestionFields question={question} update={update} disabled={disabled} />
        )}
      </OrderedList>
    </div>
  );
}
