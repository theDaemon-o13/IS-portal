import { expect, it } from 'vitest';
import { changedText, changesOf, withChange, withoutRole } from './roles-logic';

it('отметки матрицы: копятся по ролям, возврат к сохранённому — не изменение', () => {
  const role = { id: 'r1', permissions: ['ib.work'] } as unknown as Parameters<typeof changesOf>[1];
  let d = withChange({}, role, 'records.edit', true);
  d = withChange(d, role, 'ib.work', false);
  expect(changesOf(d, role)).toEqual([{ code: 'records.edit', granted: true }, { code: 'ib.work', granted: false }]);
  d = withChange(d, role, 'ib.work', true);
  expect(changesOf(d, role)).toEqual([{ code: 'records.edit', granted: true }]);
  // Право успел выдать другой администратор — отправлять нечего.
  expect(changesOf(d, { ...role, permissions: ['ib.work', 'records.edit'] })).toEqual([]);
  expect(withoutRole(d, 'r1')).toEqual({});
});

it('«Изменено N прав у роли»: склонение', () => {
  expect([1, 2, 5, 11, 12, 21, 22].map((n) => changedText(n, 'SOC').split(' ')[2])).toEqual(['право', 'права', 'прав', 'прав', 'прав', 'право', 'права']);
});
