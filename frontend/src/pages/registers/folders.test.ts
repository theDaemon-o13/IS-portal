import { describe, expect, it } from 'vitest';
import type { RegisterFolder, RegisterListItem } from '../../api/registers';
import { findRegisters, folderOptions, folderPath, otherRegisters, parentOptions, registersIn, sectionsOf, subtree, systemRegisters } from './folders';

const f = (id: string, name: string, parentId: string | null = null): RegisterFolder => ({ id, name, parentId, version: 1 });
const r = (name: string, folderId: string | null = null, over: Partial<RegisterListItem> = {}): RegisterListItem =>
  ({ id: name, name, description: '', owner: null, archived: false, system: false, systemKey: null, folderId, version: 1, fieldCount: 2, recordCount: 0, ...over });

const all = [f('waf', 'WAF'), f('dlp', 'DLP'), f('rules', 'Правила', 'waf'), f('old', 'Архив', 'rules')];
const regs = [r('Б'), r('А'), r('Сайты', 'waf'), r('Исключения', 'rules'), r('Старый', 'waf', { archived: true }),
  r('Хосты', null, { system: true, systemKey: 'asset_hosts' }), r('Инциденты', null, { system: true, systemKey: 'incidents' })];

describe('папки реестров', () => {
  it('путь, порядок дерева и варианты выбора', () => {
    expect(folderPath(all, 'old')).toBe('WAF / Правила / Архив');
    expect(subtree(all, 'waf').map((x) => x.id)).toEqual(['waf', 'rules', 'old']);
    expect(folderOptions(all).map((o) => o.label)).toEqual(['DLP', 'WAF', 'WAF / Правила', 'WAF / Правила / Архив']);
  });
  it('папку нельзя положить в себя, во вложенную и глубже пяти уровней', () => {
    expect(parentOptions(all, 'rules').map((o) => o.id)).toEqual(['dlp', 'waf']);
    const deep = [...all, f('l4', '4', 'old'), f('l5', '5', 'l4')];
    expect(parentOptions(deep, null).map((o) => o.id)).not.toContain('l5');
    expect(parentOptions(deep, 'waf')).toEqual([]);
    expect(parentOptions(deep, 'dlp').map((o) => o.id)).toEqual(['waf', 'rules', 'old', 'l4']);
  });
  it('цикл в данных не вешает страницу', () => {
    expect(folderPath([f('a', 'А', 'b'), f('b', 'Б', 'a')], 'a')).toBe('Б / А');
  });
  it('карточки: папки, затем «Без папки»; системные и свои разделы — отдельно', () => {
    const shown = otherRegisters(regs, false);
    expect(sectionsOf(all, shown, null).map((s) => [s.title, s.registers.map((x) => x.name)])).toEqual([
      ['DLP', []], ['WAF', ['Сайты']], ['WAF / Правила', ['Исключения']], ['WAF / Правила / Архив', []], ['Без папки', ['А', 'Б']],
    ]);
    expect(sectionsOf(all, shown, 'waf').map((s) => s.title)).toEqual(['WAF', 'WAF / Правила', 'WAF / Правила / Архив']);
    expect(systemRegisters(shown).map((x) => x.name)).toEqual(['Хосты']);
    expect(registersIn(otherRegisters(regs, true), 'waf').map((x) => x.name)).toEqual(['Сайты', 'Старый']);
    expect(findRegisters(shown, ' искл ').map((x) => x.name)).toEqual(['Исключения']);
  });
});
