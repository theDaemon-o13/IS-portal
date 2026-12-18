// Оформление (1.16.0, «Дизайн v2»): «Авто / Белая / Чёрная». Хранится только в localStorage (UI-состояние), на сервере
// темы нет. Прежние значения читаются как новые без миграции: «ocean» (1.13.0) и «light» → «Белая»,
// «black» (1.13.0) и «dark» → «Чёрная».

export type ThemeMode = 'auto' | 'light' | 'dark';

export const THEME_MODES: { mode: ThemeMode; label: string; title: string }[] = [
  { mode: 'auto', label: 'Авто', title: 'Как в системе: светлая — «Белая», тёмная — «Чёрная»' },
  { mode: 'light', label: 'Белая', title: 'Белая тема' },
  { mode: 'dark', label: 'Чёрная', title: 'Чёрная тема' },
];

const STORAGE_KEY = 'ibportal.theme';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface ThemeRoot {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Прочитать выбор: новые и прежние значения; неизвестное — «Авто». */
export function parseThemeMode(value: string | null | undefined): ThemeMode {
  if (value === 'light' || value === 'ocean') return 'light';
  if (value === 'dark' || value === 'black') return 'dark';
  return 'auto';
}

export function loadThemeMode(store: KeyValueStore | undefined): ThemeMode {
  try {
    return parseThemeMode(store?.getItem(STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

export function saveThemeMode(store: KeyValueStore | undefined, mode: ThemeMode): void {
  try {
    store?.setItem(STORAGE_KEY, mode);
  } catch {
    // хранилище недоступно (приватное окно) — тема просто не запомнится
  }
}

/** «Авто» снимает data-theme: работает prefers-color-scheme из tokens.css. */
export function applyThemeMode(root: ThemeRoot, mode: ThemeMode): void {
  if (mode === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', mode);
}
