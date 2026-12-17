import { useId, useState } from 'react';
import { readAttemptLimit, type AttemptLimitChoice } from './attemptLimit';
import styles from './AttemptLimitField.module.css';

const options = [
  { mode: 'once', label: 'Один раз' },
  { mode: 'custom', label: 'N раз' },
  { mode: 'unlimited', label: 'Без ограничения' },
] as const;

interface Props {
  value: AttemptLimitChoice;
  onChange: (choice: AttemptLimitChoice) => void;
  disabled?: boolean;
}

export function AttemptLimitField({ value, onChange, disabled }: Props) {
  const id = useId();
  const [checked, setChecked] = useState(false);
  const invalid = readAttemptLimit(value) === undefined;
  const showError = invalid && checked;
  const error = invalid ? 'Введите целое число от 1 до 2 147 483 647.' : '';

  return (
    <fieldset className={styles.field} disabled={disabled}>
      <legend>Сколько раз можно пройти</legend>
      {options.map(({ mode, label }) => (
        <label key={mode} className={styles.option}>
          <input
            type="radio"
            name="attemptLimitMode"
            value={mode}
            checked={value.mode === mode}
            onChange={() => {
              setChecked(false);
              onChange(mode === 'custom' ? { mode, text: '' } : { mode });
            }}
          />
          {label}
        </label>
      ))}
      {value.mode === 'custom' && (
        <div className={styles.count}>
          <label htmlFor={id}>Число прохождений</label>
          <input
            id={id}
            type="text"
            inputMode="numeric"
            required
            value={value.text}
            onChange={(event) => {
              setChecked(true);
              onChange({ mode: 'custom', text: event.target.value });
            }}
            onBlur={() => setChecked(true)}
            onInvalid={() => setChecked(true)}
            ref={(input) => input?.setCustomValidity(error)}
            aria-invalid={showError}
            aria-describedby={showError ? id + '-error' : undefined}
          />
          {showError && (
            <small id={id + '-error'} className="status-down" role="alert">
              {error}
            </small>
          )}
        </div>
      )}
    </fieldset>
  );
}
