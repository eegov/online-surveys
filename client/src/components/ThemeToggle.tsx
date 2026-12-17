import { useLayoutEffect, useState } from 'react';

export function ThemeToggle() {
  const [manual, setManual] = useState(() => document.documentElement.style.colorScheme);
  const [system] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)'));
  const [systemDark, setSystemDark] = useState(system?.matches);
  const dark = manual ? manual === 'dark' : systemDark;

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  useLayoutEffect(() => {
    if (manual || !system) return;
    const update = () => setSystemDark(system.matches);
    system.addEventListener('change', update);
    update();
    return () => system.removeEventListener('change', update);
  }, [manual, system]);

  function toggle() {
    const next = dark ? 'light' : 'dark';
    document.documentElement.style.colorScheme = next;
    setManual(next);
    try {
      localStorage.setItem('theme', next);
    } catch {
      // Выбор действует до перезагрузки страницы.
    }
  }

  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={dark ? 'Включить светлую тему' : 'Включить тёмную тему'}
      onClick={toggle}
    >
      <svg
        aria-hidden="true"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {dark ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
          </>
        ) : (
          <path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" />
        )}
      </svg>
    </button>
  );
}
