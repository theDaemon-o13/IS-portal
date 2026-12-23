import { expect, it } from 'vitest';
import { splitHits } from './highlight-logic';

const mark = (t: string, q: string) => splitHits(t, q).map((p) => (p.hit ? `[${p.text}]` : p.text)).join('');

it('подсветка: без учёта регистра, все вхождения, спецсимволы буквально', () => {
  expect(mark('Пароль домена, пароль ВМ', 'ПАРОЛЬ')).toBe('[Пароль] домена, [пароль] ВМ');
  expect(mark('Протокол (v1.2).pdf', '(v1.')).toBe('Протокол [(v1.]2).pdf');
  expect(mark('Протокол', '  ')).toBe('Протокол');
  expect(mark('Протокол', 'нет такого')).toBe('Протокол');
  expect(mark('', 'а')).toBe('');
});
