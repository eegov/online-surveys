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

function QuestionFields({
  question,
  update,
}: {
  question: ChoiceQuestion;
  update: (question: ChoiceQuestion) => void;
}) {
  return (
    <>
      <div className={styles.fields}>
        <label>
          Текст вопроса
          <textarea
            required
            maxLength={1000}
            rows={2}
            value={question.text}
            onChange={(event) => update({ ...question, text: event.target.value })}
          />
        </label>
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
        onChange={(options) => update({ ...question, options })}
      >
        {(option, change, label) => (
          <input
            aria-label={label}
            required
            maxLength={500}
            value={option.text}
            onChange={(event) => change({ ...option, text: event.target.value })}
          />
        )}
      </OrderedList>
    </>
  );
}

export function QuestionEditor({ questions, onChange }: QuestionEditorProps) {
  return (
    <div className={styles.editor}>
      <OrderedList kind="Вопрос" items={questions} create={createQuestion} onChange={onChange}>
        {(question, update) => <QuestionFields question={question} update={update} />}
      </OrderedList>
    </div>
  );
}
