import { describe, expect, it } from 'vitest';
import { TOAST_UNDO_MS, toastDuration } from './Toast';

describe('всплывающее сообщение (1.16.0)', () => {
  it('с «Отменить» живёт 8 с, без — короче', () => {
    expect(TOAST_UNDO_MS).toBe(8000);
    expect(toastDuration('ok', true)).toBe(8000);
    expect(toastDuration('ok', false)).toBeLessThan(8000);
    expect(toastDuration('warn', false)).toBeGreaterThan(toastDuration('ok', false));
  });
});
