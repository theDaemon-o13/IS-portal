import { describe, expect, it } from 'vitest';
import { sectionPath } from './sections';

describe('разделы «Инциденты» и «Реестр рисков» (1.18.0)', () => {
  it('новый адрес — только у двух системных реестров', () => {
    expect(sectionPath('risks')).toBe('/risks');
    expect(sectionPath('incidents', 'automation')).toBe('/incidents/automation');
    for (const k of ['vulns', 'awareness_employees', null, undefined, 'toString']) expect(sectionPath(k)).toBeNull();
  });
});
