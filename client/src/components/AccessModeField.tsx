import { useId } from 'react';
import styles from './AccessModeField.module.css';

const modes = [
  {
    value: 'OPEN',
    label: 'Открытый',
    description:
      'Опрос доступен по ссылке без входа. Повторные прохождения определяются по метке браузера. В другом браузере или после очистки данных ограничение может не сработать.',
  },
  {
    value: 'AUTHENTICATED',
    label: 'Только для авторизованных',
    description:
      'Чтобы пройти опрос, нужно войти. Прохождения учитываются по аккаунту, даже если сменить браузер.',
  },
] as const;

export type AccessMode = (typeof modes)[number]['value'];

interface Props {
  value?: AccessMode;
  onChange: (mode: AccessMode) => void;
  disabled?: boolean;
}

export function AccessModeField({ value = 'OPEN', onChange, disabled }: Props) {
  const id = useId();
  return (
    <fieldset className={styles.field} disabled={disabled}>
      <legend>Режим доступа</legend>
      {modes.map((mode) => {
        const labelId = id + mode.value;
        const descriptionId = labelId + '-description';
        return (
          <label className={styles.option} key={mode.value}>
            <input
              type="radio"
              name="accessMode"
              value={mode.value}
              checked={value === mode.value}
              onChange={() => onChange(mode.value)}
              aria-labelledby={labelId}
              aria-describedby={descriptionId}
            />
            <strong id={labelId}>{mode.label}</strong>
            <small id={descriptionId}>{mode.description}</small>
          </label>
        );
      })}
    </fieldset>
  );
}
