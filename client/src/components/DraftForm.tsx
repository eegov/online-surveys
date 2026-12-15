import { useLayoutEffect, useEffect, useRef, useState, type SubmitEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { SessionExpiredError } from '../api/auth';
import {
  deleteDraft,
  draftMessage,
  saveDraft,
  titleLimit,
  type Draft,
  type DraftFields,
} from '../api/drafts';
import styles from './DraftForm.module.css';

interface Props {
  userId: number | string;
  draft?: Draft;
  freezeFields?: boolean;
  onStatusChange?: (status: { dirty: boolean; busy: boolean; error: boolean }) => void;
  onExpired: () => void;
}

function useDraftAction({ draft, userId, onExpired }: Props) {
  const navigate = useNavigate();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<'saving' | 'deleting' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => () => active.current?.abort(), []);

  async function run(
    kind: 'saving' | 'deleting',
    action: (signal: AbortSignal) => Promise<string>,
  ) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setError('');
    setPending(kind);
    try {
      const target = await action(signal);
      if (!signal.aborted) await navigate(target, { replace: true });
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof SessionExpiredError) {
        onExpired();
        return;
      }
      const fallback =
        kind === 'saving'
          ? 'Не удалось подтвердить сохранение. Проверьте список опросов перед повторной отправкой.'
          : 'Не удалось подтвердить удаление. Проверьте список опросов.';
      setError(draftMessage(reason, fallback));
    } finally {
      active.current = null;
      if (!signal.aborted) setPending(null);
    }
  }

  function save(fields: DraftFields) {
    void run('saving', async (signal) => {
      const saved = await saveDraft(draft?.id, fields, userId, signal);
      return draft ? '/surveys' : '/surveys/' + saved.id + '/edit';
    });
  }

  function remove() {
    if (
      !draft ||
      !window.confirm('Удалить опрос «' + draft.title + '»? Это действие нельзя отменить.')
    )
      return;
    void run('deleting', async (signal) => {
      await deleteDraft(draft.id, userId, signal);
      return '/surveys';
    });
  }

  return { save, remove, pending, error };
}

function DraftActions({
  editing,
  locked,
  pending,
  remove,
}: {
  editing: boolean;
  locked: boolean;
  pending: 'saving' | 'deleting' | null;
  remove: () => void;
}) {
  return (
    <div className={styles.actions}>
      <button type="submit" disabled={locked}>
        {pending === 'saving' ? 'Сохраняем…' : editing ? 'Сохранить изменения' : 'Создать черновик'}
      </button>
      {!pending && <Link to="/surveys">К списку опросов</Link>}
      {editing && (
        <button className={styles.remove} type="button" disabled={locked} onClick={remove}>
          {pending === 'deleting' ? 'Удаляем…' : 'Удалить опрос'}
        </button>
      )}
    </div>
  );
}

function isDirty(form: HTMLFormElement, draft: Draft) {
  const data = new FormData(form);
  return data.get('title') !== draft.title || data.get('description') !== (draft.description ?? '');
}
export function DraftForm({
  draft,
  userId,
  onExpired,
  freezeFields = false,
  onStatusChange,
}: Props) {
  const { save, remove, pending, error } = useDraftAction({ draft, userId, onExpired });
  const titleInput = useRef<HTMLInputElement>(null);
  const [validation, setValidation] = useState('');

  const [dirty, setDirty] = useState(false);
  const locked = !!pending || freezeFields;
  useLayoutEffect(() => {
    onStatusChange?.({ dirty, busy: !!pending, error: !!error });
  }, [onStatusChange, dirty, pending, error]);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const data = new FormData(event.currentTarget);
    const title = String(data.get('title')).trim();
    if (!title || Array.from(title).length > titleLimit) {
      setValidation(!title ? 'Укажите название опроса.' : 'Сократите название до 200 символов.');
      titleInput.current?.focus();
      return;
    }
    setValidation('');
    const description = String(data.get('description'));
    save({ title, description: description || null });
  }

  return (
    <form
      onChange={(event) => {
        if (!draft) return;
        setDirty(isDirty(event.currentTarget, draft));
      }}
      className={styles.form}
      onSubmit={submit}
      aria-busy={!!pending}
      noValidate
    >
      <label htmlFor="title">Название опроса</label>
      <input
        id="title"
        name="title"
        ref={titleInput}
        required
        defaultValue={draft?.title}
        aria-invalid={!!validation}
        aria-describedby={validation ? 'limit title-error' : 'limit'}
        readOnly={locked}
        onChange={() => setValidation('')}
      />
      <span id="limit">До {titleLimit} символов</span>
      {validation && (
        <p id="title-error" role="alert" className="status-down">
          {validation}
        </p>
      )}
      <label htmlFor="description">Описание</label>
      <textarea
        id="description"
        name="description"
        rows={5}
        defaultValue={draft?.description ?? ''}
        readOnly={locked}
        aria-describedby="optional"
      />
      <span id="optional">Необязательно</span>
      {error && (
        <p role="alert" className="status-down">
          {error}
        </p>
      )}
      <DraftActions locked={locked} editing={!!draft} pending={pending} remove={remove} />
    </form>
  );
}
