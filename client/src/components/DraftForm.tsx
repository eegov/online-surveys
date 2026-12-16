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
  error?: boolean;
}

interface Props {
  userId: number | string;
  draft?: Draft;
  onExpired: () => void;
  stayOnSave?: boolean;
  blockActions?: boolean;
  freezeFields?: boolean;
  settingsLocked?: boolean;
  allowDelete?: boolean;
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
  allowDelete = true,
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
      !allowDelete ||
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
  allowDelete,
  pending,
  blocked,
  remove,
}: {
  editing: boolean;
  allowDelete: boolean;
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
      {editing && allowDelete && (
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
  error: boolean,
  onStatusChange?: (status: DraftFormStatus) => void,
) {
  const dirty = isDraftDirty(draft, titleValue, descriptionValue) || settingsChanged;
  useEffect(() => {
    onStatusChange?.({ dirty, busy, error });
  }, [dirty, busy, error, onStatusChange]);
  useEffect(() => () => onStatusChange?.({ dirty: false, busy: false }), [onStatusChange]);
}

function useLimit(draft: Draft | undefined, locked: boolean | undefined) {
  const initial = draft?.attemptLimit ?? null;
  const [selected, setChoice] = useState(() => attemptLimitChoice(initial));
  const choice = locked ? attemptLimitChoice(initial) : selected;
  const value = readAttemptLimit(choice);
  return {
    choice,
    setChoice,
    invalid: value === undefined,
    changed: value !== initial,
    update: value === initial ? undefined : value,
  };
}

function useDraftSettings(props: Props) {
  const limit = useLimit(props.draft, props.settingsLocked);
  const initialMode = props.draft?.accessMode ?? 'OPEN';
  const [selectedMode, setAccessMode] = useState<AccessMode>(initialMode);
  const accessMode = props.settingsLocked ? initialMode : selectedMode;
  const actions = useDraftAction({
    ...props,
    onSaved(saved) {
      setAccessMode(saved.accessMode ?? 'OPEN');
      limit.setChoice(attemptLimitChoice(saved.attemptLimit ?? null));
      props.onSaved?.(saved);
    },
  });
  const modeUpdate = props.draft && accessMode === initialMode ? undefined : accessMode;
  return {
    ...actions,
    accessMode,
    setAccessMode,
    modeUpdate,
    limit,
    dirty: accessMode !== initialMode || limit.changed,
  };
}

function AccessSettings({
  settings,
  disabled,
}: {
  settings: ReturnType<typeof useDraftSettings>;
  disabled: boolean;
}) {
  const { accessMode, setAccessMode, clearNotice } = settings;
  return (
    <>
      <AccessModeField
        value={accessMode}
        disabled={disabled}
        onChange={(value) => {
          setAccessMode(value);
          clearNotice();
        }}
      />
      <AttemptLimitField
        value={settings.limit.choice}
        disabled={disabled}
        onChange={(value) => {
          settings.limit.setChoice(value);
          clearNotice();
        }}
      />
    </>
  );
}

export function DraftForm(props: Props) {
  const { draft, onStatusChange } = props;
  const blockActions = Boolean(props.blockActions);
  const settings = useDraftSettings(props);
  const { save, remove, pending, error, notice, clearNotice } = settings;
  const { modeUpdate } = settings;
  const titleInput = useRef<HTMLInputElement>(null);
  const [validation, setValidation] = useState('');
  const [titleValue, setTitleValue] = useState(draft?.title ?? '');
  const [descriptionValue, setDescriptionValue] = useState(draft?.description ?? '');

  const busy = pending !== null;
  useDraftStatusReporter(
    draft,
    titleValue,
    descriptionValue,
    settings.dirty,
    busy,
    !!error,
    onStatusChange,
  );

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
    if (settings.limit.invalid) {
      event.currentTarget.reportValidity();
      return;
    }
    save({
      title,
      description: description || null,
      accessMode: modeUpdate,
      attemptLimit: settings.limit.update,
    });
  }

  return (
    <form className={styles.form} onSubmit={submit} aria-busy={busy} noValidate>
      <DraftFieldsInputs
        draft={draft}
        titleInput={titleInput}
        validation={validation}
        locked={busy || !!props.freezeFields}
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
      <AccessSettings
        settings={settings}
        disabled={busy || blockActions || !!props.settingsLocked}
      />
      <DraftFeedback error={error} notice={notice} />
      <DraftActions
        editing={Boolean(draft)}
        allowDelete={props.allowDelete !== false}
        pending={pending}
        blocked={blockActions}
        remove={remove}
      />
    </form>
  );
}
