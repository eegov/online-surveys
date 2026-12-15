import { useEffect, useRef, useState, type RefObject, type SubmitEvent } from 'react';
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
import { AttemptLimitField } from './AttemptLimitField';
import { attemptLimitChoice, readAttemptLimit } from './attemptLimit';
import { AccessModeField, type AccessMode } from './AccessModeField';
import styles from './DraftForm.module.css';

export interface DraftFormStatus {
  dirty: boolean;
  busy: boolean;
}

interface Props {
  userId: number | string;
  draft?: Draft;
  onExpired: () => void;
  stayOnSave?: boolean;
  blockActions?: boolean;
  onSaved?: (draft: Draft) => void;
  onBusyChange?: (busy: boolean) => void;
  onStatusChange?: (status: DraftFormStatus) => void;
}

const failureFallbacks: Record<'saving' | 'deleting', string> = {
  saving: 'Не удалось подтвердить сохранение. Проверьте список опросов перед повторной отправкой.',
  deleting: 'Не удалось подтвердить удаление. Проверьте список опросов.',
};

function useDraftAction({
  userId,
  draft,
  onExpired,
  stayOnSave,
  blockActions,
  onSaved,
  onBusyChange,
}: Props) {
  const navigate = useNavigate();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<'saving' | 'deleting' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(
    () => () => {
      active.current?.abort();
      onBusyChange?.(false);
    },
    [onBusyChange],
  );

  function setBusy(next: 'saving' | 'deleting' | null) {
    setPending(next);
    onBusyChange?.(next !== null);
  }

  async function run(
    kind: 'saving' | 'deleting',
    action: (signal: AbortSignal) => Promise<string | null>,
  ) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setError('');
    setNotice('');
    setBusy(kind);
    try {
      const target = await action(signal);
      if (signal.aborted) return;
      if (target) await navigate(target, { replace: true });
      else setNotice('Название и описание сохранены. Сохраните вопросы перед выходом.');
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof SessionExpiredError) onExpired();
      else setError(draftMessage(reason, failureFallbacks[kind]));
    } finally {
      active.current = null;
      if (!signal.aborted) setBusy(null);
    }
  }

  function save(fields: DraftFields) {
    if (blockActions) return;
    void run('saving', async (signal) => {
      const saved = await saveDraft(draft?.id, fields, userId, signal);
      if (!draft) return '/surveys/' + saved.id + '/edit';
      onSaved?.(saved);
      return stayOnSave ? null : '/surveys';
    });
  }

  function remove() {
    if (
      blockActions ||
      !draft ||
      !window.confirm('Удалить опрос «' + draft.title + '»? Это действие нельзя отменить.')
    )
      return;
    void run('deleting', async (signal) => {
      await deleteDraft(draft.id, userId, signal);
      return '/surveys';
    });
  }

  return { save, remove, pending, error, notice, clearNotice: () => setNotice('') };
}

function DraftActions({
  editing,
  pending,
  blocked,
  remove,
}: {
  editing: boolean;
  pending: 'saving' | 'deleting' | null;
  blocked: boolean;
  remove: () => void;
}) {
  const disabled = !!pending || blocked;
  return (
    <div className={styles.actions}>
      <button type="submit" disabled={disabled}>
        {pending === 'saving' ? 'Сохраняем…' : editing ? 'Сохранить изменения' : 'Создать черновик'}
      </button>
      {!pending && <Link to="/surveys">К списку опросов</Link>}
      {editing && (
        <button className={styles.remove} type="button" disabled={disabled} onClick={remove}>
          {pending === 'deleting' ? 'Удаляем…' : 'Удалить опрос'}
        </button>
      )}
    </div>
  );
}

function DraftFeedback({ error, notice }: { error: string; notice: string }) {
  return (
    <>
      {error && (
        <p role="alert" className="status-down">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}

function isDraftDirty(draft: Draft | undefined, title: string, description: string): boolean {
  if (!draft) return title.trim().length > 0 || description.trim().length > 0;
  return title.trim() !== draft.title || (description || null) !== draft.description;
}

function DraftFieldsInputs({
  draft,
  titleInput,
  validation,
  locked,
  onTitleChange,
  onDescriptionChange,
}: {
  draft?: Draft;
  titleInput: RefObject<HTMLInputElement | null>;
  validation: string;
  locked: boolean;
  onTitleChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
}) {
  return (
    <>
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
        onChange={(event) => onTitleChange(event.target.value)}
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
        onChange={(event) => onDescriptionChange(event.target.value)}
      />
      <span id="optional">Необязательно</span>
    </>
  );
}

function validateTitle(title: string): string {
  if (!title) return 'Укажите название опроса.';
  return Array.from(title).length > titleLimit ? 'Сократите название до 200 символов.' : '';
}

function useDraftStatusReporter(
  draft: Draft | undefined,
  titleValue: string,
  descriptionValue: string,
  settingsChanged: boolean,
  busy: boolean,
  onStatusChange?: (status: DraftFormStatus) => void,
) {
  const dirty = isDraftDirty(draft, titleValue, descriptionValue) || settingsChanged;
  useEffect(() => {
    onStatusChange?.({ dirty, busy });
  }, [dirty, busy, onStatusChange]);
  useEffect(() => () => onStatusChange?.({ dirty: false, busy: false }), [onStatusChange]);
}

function useDraftSettings(props: Props) {
  const { draft } = props;
  const initialLimit = draft?.attemptLimit ?? null;
  const [choice, setChoice] = useState(() => attemptLimitChoice(initialLimit));
  const attemptLimit = readAttemptLimit(choice);
  const initialMode = draft?.accessMode ?? 'OPEN';
  const [accessMode, setAccessMode] = useState<AccessMode>(initialMode);
  const actions = useDraftAction({
    ...props,
    onSaved(saved) {
      setAccessMode(saved.accessMode ?? 'OPEN');
      setChoice(attemptLimitChoice(saved.attemptLimit ?? null));
      props.onSaved?.(saved);
    },
  });
  const modeChanged = accessMode !== initialMode;
  const limitChanged = attemptLimit !== initialLimit;
  const fields = {
    accessMode: !draft || modeChanged ? accessMode : undefined,
    attemptLimit: limitChanged ? attemptLimit : undefined,
  };
  return {
    ...actions,
    fields,
    accessMode,
    setAccessMode,
    choice,
    setChoice,
    invalid: attemptLimit === undefined,
    dirty: modeChanged || limitChanged,
  };
}

export function DraftForm(props: Props) {
  const { draft, onStatusChange } = props;
  const blockActions = Boolean(props.blockActions);
  const settings = useDraftSettings(props);
  const { save, remove, pending, error, notice, clearNotice } = settings;
  const titleInput = useRef<HTMLInputElement>(null);
  const [validation, setValidation] = useState('');
  const [titleValue, setTitleValue] = useState(draft?.title ?? '');
  const [descriptionValue, setDescriptionValue] = useState(draft?.description ?? '');

  const busy = pending !== null;
  useDraftStatusReporter(draft, titleValue, descriptionValue, settings.dirty, busy, onStatusChange);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blockActions) return;
    const data = new FormData(event.currentTarget);
    const title = String(data.get('title')).trim();
    const message = validateTitle(title);
    if (message) {
      setValidation(message);
      titleInput.current?.focus();
      return;
    }
    setValidation('');
    const description = String(data.get('description'));
    if (settings.invalid) {
      event.currentTarget.reportValidity();
      return;
    }
    save({ title, description: description || null, ...settings.fields });
  }

  return (
    <form className={styles.form} onSubmit={submit} aria-busy={busy} noValidate>
      <DraftFieldsInputs
        draft={draft}
        titleInput={titleInput}
        validation={validation}
        locked={busy}
        onTitleChange={(value) => {
          setTitleValue(value);
          setValidation('');
          clearNotice();
        }}
        onDescriptionChange={(value) => {
          setDescriptionValue(value);
          clearNotice();
        }}
      />
      <AccessModeField
        value={settings.accessMode}
        disabled={busy || blockActions}
        onChange={(value) => {
          settings.setAccessMode(value);
          clearNotice();
        }}
      />
      <AttemptLimitField
        value={settings.choice}
        disabled={busy || blockActions}
        onChange={(value) => {
          settings.setChoice(value);
          clearNotice();
        }}
      />
      <DraftFeedback error={error} notice={notice} />
      <DraftActions
        editing={Boolean(draft)}
        pending={pending}
        blocked={blockActions}
        remove={remove}
      />
    </form>
  );
}
