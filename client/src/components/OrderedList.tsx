import { useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import styles from './QuestionEditor.module.css';

interface OrderedListProps<T> {
  kind: 'Вопрос' | 'Вариант';
  items: readonly T[];
  create: () => T;
  onChange: (items: T[]) => void;
  disabled?: boolean;
  children: (item: T, update: (item: T) => void, label: string) => ReactNode;
}

function useListFocus() {
  const list = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const pending = useRef<number | HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const target = pending.current;
    pending.current = null;
    if (typeof target === 'number') {
      const field = list.current?.children[target]?.querySelector<HTMLElement>('textarea, input');
      (field ?? add.current)?.focus();
    } else {
      target?.focus();
    }
  });
  function focusAfterChange(target: number | HTMLButtonElement) {
    pending.current = target;
  }
  return { list, add, focusAfterChange };
}

function useSorting<T extends { id: string | number }>(
  items: readonly T[],
  onChange: (items: T[]) => void,
  kind: string,
  disabled: boolean,
) {
  const source = useRef<T['id'] | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [message, announce] = useState('');
  function move(from: number, to: number) {
    if (disabled || from < 0 || from === to || to < 0 || to >= items.length) return;
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    onChange(next);
    const position = kind + ' ' + (from + 1) + ' перемещён на позицию ' + (to + 1);
    // При повторе той же перестановки текст в области статуса тоже должен измениться.
    announce((previous) => (previous === position ? position + ' из ' + items.length : position));
  }
  function end() {
    source.current = null;
    setOver(null);
  }
  function handle(item: T) {
    return {
      draggable: !disabled && items.length > 1,
      onDragStart(event: DragEvent) {
        if (disabled) return;
        source.current = item.id;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-survey-item', kind);
      },
      onDragEnd: end,
    };
  }
  function target(index: number) {
    return {
      onDragOver(event: DragEvent) {
        if (disabled || source.current === null) return;
        event.preventDefault();
        setOver(index);
      },
      onDrop(event: DragEvent) {
        if (disabled || source.current === null) return;
        event.preventDefault();
        move(
          items.findIndex((item) => item.id === source.current),
          index,
        );
        end();
      },
      'data-over': !disabled && over === index,
    };
  }
  return { handle, target, move, message };
}

interface ItemActionsProps {
  name: string;
  index: number;
  count: number;
  isQuestion: boolean;
  disabled: boolean;
  onMove: (from: number, to: number, button: HTMLButtonElement) => void;
  onRemove: (index: number) => void;
}

function ItemActions({
  name,
  index,
  count,
  isQuestion,
  disabled,
  onMove,
  onRemove,
}: ItemActionsProps) {
  return (
    <div className={styles.actions}>
      {[-1, 1].map((step) => {
        const outOfRange = index + step < 0 || index + step >= count;
        return (
          <button
            key={step}
            type="button"
            disabled={disabled}
            aria-label={'Переместить ' + name + (step < 0 ? ' вверх' : ' вниз')}
            aria-disabled={disabled || outOfRange}
            onClick={(event) => {
              if (!disabled && !outOfRange) onMove(index, index + step, event.currentTarget);
            }}
          >
            {step < 0 ? '↑' : '↓'}
          </button>
        );
      })}
      <button
        type="button"
        aria-label={'Удалить ' + name}
        disabled={disabled || (!isQuestion && count === 1)}
        onClick={() => onRemove(index)}
      >
        Удалить
      </button>
    </div>
  );
}

export function OrderedList<T extends { id: string | number }>({
  kind,
  items,
  onChange,
  children,
  create,
  disabled = false,
}: OrderedListProps<T>) {
  const isQuestion = kind === 'Вопрос';
  const sort = useSorting(items, onChange, kind, disabled);
  const { list, add, focusAfterChange } = useListFocus();
  function remove(index: number) {
    if (disabled) return;
    focusAfterChange(Math.min(index, items.length - 2));
    onChange(items.filter((_, i) => i !== index));
  }
  function append() {
    if (disabled) return;
    focusAfterChange(items.length);
    onChange([...items, create()]);
  }
  return (
    <>
      <div ref={list} className={isQuestion ? styles.questions : styles.options}>
        {items.map((item, index) => {
          const label = kind + ' ' + (index + 1);
          const name = label.toLowerCase();
          const fields = children(
            item,
            (value) => {
              if (!disabled) onChange(items.with(index, value));
            },
            label,
          );
          return (
            <div key={item.id} role="group" aria-label={label} {...sort.target(index)}>
              <span
                {...sort.handle(item)}
                title={!disabled && items.length > 1 ? 'Перетащить ' + name : undefined}
              >
                {label}
              </span>
              {!isQuestion && fields}
              <ItemActions
                name={name}
                index={index}
                count={items.length}
                isQuestion={isQuestion}
                disabled={disabled}
                onMove={(from, to, button) => {
                  focusAfterChange(button);
                  sort.move(from, to);
                }}
                onRemove={remove}
              />
              {isQuestion && fields}
            </div>
          );
        })}
      </div>
      <span className={styles.hidden} role="status" aria-atomic="true">
        {sort.message}
      </span>
      <button
        type="button"
        data-add-question={isQuestion || undefined}
        ref={add}
        disabled={disabled}
        onClick={append}
      >
        {isQuestion ? 'Добавить вопрос' : 'Добавить вариант'}
      </button>
    </>
  );
}
