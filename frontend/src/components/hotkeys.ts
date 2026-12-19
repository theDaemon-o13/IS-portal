// Горячие клавиши (1.16.0, задание, раздел 8): не срабатывают в полях ввода, редакторе и при открытом окне.
import { useEffect, useRef } from 'react';

/** Фокус в поле ввода, списке, редакторе — одиночные клавиши (C, /, J, K, X) не перехватываем. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as { tagName?: unknown; isContentEditable?: unknown; type?: unknown } | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable === true) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
}

/** Открыто модальное окно или панель поверх страницы — клавиши страницы молчат. */
export function modalOpen(): boolean {
  return !!document.querySelector('[aria-modal="true"]');
}

export interface HotkeyOptions {
  /** Срабатывать и в поле ввода (Ctrl K, Esc). */
  inInputs?: boolean;
  /** Срабатывать и при открытом окне. */
  inModals?: boolean;
  enabled?: boolean;
}

/**
 * key — «k», «/», «ctrl+k» (на Mac — и ⌘K), «escape». Обработчик вызывается с preventDefault.
 */
export function useHotkey(key: string, handler: (e: KeyboardEvent) => void, opts: HotkeyOptions = {}) {
  const ref = useRef(handler);
  ref.current = handler;
  const { inInputs = false, inModals = false, enabled = true } = opts;
  useEffect(() => {
    if (!enabled) return undefined;
    const want = key.toLowerCase().split('+');
    const base = want[want.length - 1] ?? '';
    const ctrl = want.includes('ctrl');
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (ctrl !== mod || e.altKey) return;
      // Буква — по физической клавише: «C» срабатывает и в русской раскладке («С»).
      const pressed = base.length === 1 && /[a-z]/.test(base) ? e.code === `Key${base.toUpperCase()}` : e.key.toLowerCase() === base;
      if (!pressed) return;
      if (!inInputs && isTypingTarget(e.target)) return;
      if (!inModals && modalOpen()) return;
      e.preventDefault();
      ref.current(e);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [key, inInputs, inModals, enabled]);
}

/** Подпись сочетания для текущей системы: «Ctrl K» или «⌘K». */
export function shortcutLabel(key: string): string {
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return key.replace(/ctrl\+/i, mac ? '⌘' : 'Ctrl ').replace(/\b([a-z])$/, (m) => m.toUpperCase());
}
