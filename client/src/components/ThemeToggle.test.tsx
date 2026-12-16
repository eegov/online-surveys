import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThemeToggle } from './ThemeToggle';

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.style.removeProperty('color-scheme');
  delete document.documentElement.dataset.theme;
  localStorage.removeItem('theme');
});

function systemTheme(matches: boolean) {
  const media = Object.assign(new EventTarget(), { matches });
  vi.stubGlobal('matchMedia', () => media);
  return (dark: boolean) => {
    media.matches = dark;
    act(() => {
      media.dispatchEvent(new Event('change'));
    });
  };
}

it('следует за системой без записи автоматической темы в хранилище', () => {
  const change = systemTheme(true);
  render(<ThemeToggle />);
  const button = screen.getByRole('button', { name: 'Включить светлую тему' });
  expect(document.documentElement.dataset.theme).toBe('dark');
  change(false);
  expect(document.documentElement.dataset.theme).toBe('light');
  expect(button).toHaveAccessibleName('Включить тёмную тему');
  expect(localStorage.getItem('theme')).toBeNull();
});

it('сохраняет ручную тему и игнорирует дальнейшие изменения системы', () => {
  const change = systemTheme(false);
  render(<ThemeToggle />);
  const button = screen.getByRole('button');
  fireEvent.click(button);
  change(true);
  change(false);
  expect(button).toHaveAccessibleName('Включить светлую тему');
  expect(document.documentElement.style.colorScheme).toBe('dark');
  expect(localStorage.getItem('theme')).toBe('dark');
  fireEvent.click(button);
  expect(localStorage.getItem('theme')).toBe('light');
  expect(document.documentElement.style.colorScheme).toBe('light');
});

it('учитывает выбор из head и переключает тему даже при запрете записи', () => {
  systemTheme(false);
  document.documentElement.style.colorScheme = 'dark';
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('SecurityError');
  });
  render(<ThemeToggle />);
  fireEvent.click(screen.getByRole('button', { name: 'Включить светлую тему' }));
  expect(document.documentElement.style.colorScheme).toBe('light');
  expect(screen.getByRole('button')).toHaveAccessibleName('Включить тёмную тему');
});
