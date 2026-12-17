interface Question {
  id: number;
  text: string;
  required: boolean;
}

export type ResponseQuestion = Question &
  (
    | { type: 'TEXT' }
    | {
        type: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE';
        options: readonly { id: number; text: string }[];
        allowOther: boolean;
      }
  );

export interface ResponseSurvey {
  id: number;
  title: string;
  description?: string | null;
  questions: readonly ResponseQuestion[];
}

// В V1 выбранный вариант и свободный текст хранятся отдельными строками.
export type ResponseAnswer =
  | { questionId: number; optionId: number; textValue?: never }
  | { questionId: number; textValue: string; optionId?: never };

export interface DraftAnswer {
  optionIds: readonly number[];
  other: boolean;
  text: string;
}

// HTML maxLength и Java String.length считают единицы UTF-16.
export const answerLimit = 4000;

export const emptyAnswer: DraftAnswer = { optionIds: [], other: false, text: '' };

export function readAnswer(question: ResponseQuestion, draft: DraftAnswer) {
  const values: ResponseAnswer[] = [];
  const questionId = question.id;
  const textValue = draft.text.trim();
  if (question.type !== 'TEXT') {
    for (const option of question.options) {
      if (draft.optionIds.includes(option.id)) values.push({ questionId, optionId: option.id });
    }
    if (question.allowOther && draft.other) {
      if (!textValue) return { values, error: 'Уточните ответ в поле «Другое».' };
      values.push({ questionId, textValue });
    }
  } else if (textValue) {
    values.push({ questionId, textValue });
  }

  const error = question.required && values.length === 0 ? 'Ответьте на этот вопрос.' : '';
  return { values, error };
}
