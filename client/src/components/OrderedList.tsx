import { useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import styles from './QuestionEditor.module.css';

interface OrderedListProps<T> {
  kind: 'Вопрос' | 'Вариант';
  items: readonly T[];
  create: () => T;
  onChange: (items: T[]) => void;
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
) {
  const source = useRef<T['id'] | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [message, announce] = useState('');
  function move(from: number, to: number) {
    if (from < 0 || from === to || to < 0 || to >= items.length) return;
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
      draggable: items.length > 1,
      onDragStart(event: DragEvent) {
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
        if (source.current === null) return;
        event.preventDefault();
        setOver(index);
      },
      onDrop(event: DragEvent) {
        if (source.current === null) return;
        event.preventDefault();
        move(
          items.findIndex((item) => item.id === source.current),
          index,
        );
        end();
      },
      'data-over': over === index,
    };
  }
  return { handle, target, move, message };
}

export function OrderedList<T extends { id: string | number }>({
  kind,
  items,
  onChange,
  children,
  create,
}: OrderedListProps<T>) {
  const isQuestion = kind === 'Вопрос';
  const sort = useSorting(items, onChange, kind);
  const { list, add, focusAfterChange } = useListFocus();
  function remove(index: number) {
    focusAfterChange(Math.min(index, items.length - 2));
    onChange(items.filter((_, i) => i !== index));
  }
  function append() {
    focusAfterChange(items.length);
    onChange([...items, create()]);
  }
  return (
    <>
      <div ref={list} className={isQuestion ? styles.questions : styles.options}>
        {items.map((item, index) => {
          const label = kind + ' ' + (index + 1);
          const name = label.toLowerCase();
          const fields = children(item, (value) => onChange(items.with(index, value)), label);
          return (
            <div key={item.id} role="group" aria-label={label} {...sort.target(index)}>
              <span
                {...sort.handle(item)}
                title={items.length > 1 ? 'Перетащить ' + name : undefined}
              >
                {label}
              </span>
              {!isQuestion && fields}
              <div className={styles.actions}>
                {[-1, 1].map((step) => (
                  <button
                    key={step}
                    type="button"
                    aria-label={'Переместить ' + name + (step < 0 ? ' вверх' : ' вниз')}
                    aria-disabled={!items[index + step]}
                    onClick={(event) => {
                      if (!items[index + step]) return;
                      focusAfterChange(event.currentTarget);
                      sort.move(index, index + step);
                    }}
                  >
                    {step < 0 ? '↑' : '↓'}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label={'Удалить ' + name}
                  disabled={!isQuestion && items.length === 1}
                  onClick={() => remove(index)}
                >
                  Удалить
                </button>
              </div>
              {isQuestion && fields}
            </div>
          );
        })}
      </div>
      <span className={styles.hidden} role="status" aria-atomic="true">
        {sort.message}
      </span>
      <button type="button" ref={add} onClick={append}>
        {isQuestion ? 'Добавить вопрос' : 'Добавить вариант'}
      </button>
    </>
  );
}
