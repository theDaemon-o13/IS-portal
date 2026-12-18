import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast } from './contrast';

// Таблица пар токенов (план 1.16.0, раздел 10; задание, раздел 1): текст — 4,5, крупное и не текст — 3.
const css = readFileSync(join(__dirname, '..', 'styles', 'tokens.css'), 'utf8');

function block(selector: RegExp): Record<string, string> {
  const m = selector.exec(css);
  if (!m) throw new Error(`Нет блока ${selector}`);
  const body = css.slice(m.index + m[0].length, css.indexOf('}', m.index + m[0].length));
  const out: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)) {
    if (name && value) out[name] = value.toLowerCase();
  }
  return out;
}

const themes = {
  'Белая': block(/:root\{/),
  'Чёрная': block(/:root\[data-theme="dark"\],\.wall-dark\{/),
};
const darkBySystem = block(/:root:not\(\[data-theme="light"\]\)\{/);

const WHITE = '#ffffff';
const TEXT = 4.5;
const NON_TEXT = 3;
// [назначение, передний план, фон, норма]
const PAIRS: [string, string, string, number][] = [
  ['текст на фоне страницы', 'text', 'bg', TEXT],
  ['текст на карточке', 'text', 'surface', TEXT],
  ['вторичный текст', 'text-2', 'surface', TEXT],
  ['приглушённый на карточке', 'muted', 'surface', TEXT],
  ['приглушённый на фоне', 'muted', 'bg', TEXT],
  ['приглушённый на утопленном', 'muted', 'sunken', TEXT],
  ['приглушённый на шапке таблицы', 'muted', 'surface-2', TEXT],
  ['слабый (плейсхолдер)', 'faint', 'surface', TEXT],
  ['ссылка', 'accent-text', 'surface', TEXT],
  ['синяя метка', 'accent-text', 'accent-soft', TEXT],
  ['главная кнопка', 'on-accent', 'accent', TEXT],
  ['главная кнопка при наведении', 'on-accent', 'accent-hover', TEXT],
  ['просрочка текстом', 'danger', 'surface', TEXT],
  ['красная метка', 'danger', 'danger-soft', TEXT],
  ['красный счётчик, опасная кнопка', 'on-danger', 'danger', TEXT],
  ['успех текстом', 'ok', 'surface', TEXT],
  ['зелёная метка', 'ok', 'ok-soft', TEXT],
  ['текст на зелёном', 'on-ok', 'ok', TEXT],
  ['критичность «Высокая»', 'warn', 'warn-soft', TEXT],
  ['«На проверке», инверсная метка', 'on-inverse', 'inverse', TEXT],
  ['полоса «≤ 7 дн», фокус', 'accent', 'surface', NON_TEXT],
  ['граница поля ввода', 'border-field', 'surface', NON_TEXT],
  ['полоса «просрочено»', 'inverse', 'surface', NON_TEXT],
  ['полоса «просрочено» (красная)', 'danger', 'sunken', NON_TEXT],
];

describe('контраст токенов «Дизайн v2»', () => {
  for (const [theme, t] of Object.entries(themes)) {
    for (const [label, fg, bg, min] of PAIRS) {
      it(`${theme}: ${label} (${fg} / ${bg}) ≥ ${min}`, () => {
        const a = t[fg];
        const b = t[bg];
        expect(a, `нет токена --${fg}`).toBeDefined();
        expect(b, `нет токена --${bg}`).toBeDefined();
        expect(contrast(a ?? '', b ?? '')).toBeGreaterThanOrEqual(min);
      });
    }
  }

  it('белый на акценте в обеих темах — не ниже 4,5 (эталон выбрал акцент под белый текст)', () => {
    expect(contrast(WHITE, themes['Белая'].accent ?? '')).toBeGreaterThanOrEqual(TEXT);
    expect(contrast(WHITE, themes['Чёрная'].accent ?? '')).toBeGreaterThanOrEqual(TEXT);
  });

  it('чёрная тема по системе и по выбору — одни значения', () => {
    expect(darkBySystem).toEqual(themes['Чёрная']);
  });

  it('значения эталона ui.css не изменены, кроме согласованных поправок', () => {
    expect(themes['Белая']).toMatchObject({ bg: '#f5f5f5', surface: '#ffffff', text: '#0a0a0a', accent: '#0a66d1', danger: '#c4320a', inverse: '#0a0a0a' });
    expect(themes['Чёрная']).toMatchObject({ bg: '#000000', surface: '#0a0a0a', text: '#fafafa', accent: '#0a6fe0', danger: '#ff8a66', inverse: '#fafafa' });
    expect(themes['Чёрная']['accent-hover']).toBe('#085ac0');
  });
});
