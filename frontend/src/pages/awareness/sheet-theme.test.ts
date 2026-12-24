// Лист письма всегда светлый: цвет, взятый из темы портала, в чёрной теме делает текст на листе нечитаемым (1.18.2).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../styles/awareness.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: (m[1] ?? '').trim(), body: m[2] ?? '' }));
/** Токены размеров от темы не зависят. */
const isColor = (t: string) => !/^--(r|f|d|ease)-/.test(t);
const usedBy = (part: RegExp) => new Set(rules.filter((r) => part.test(r.selector)).flatMap((r) => [...r.body.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1] as string)).filter(isColor));
const definedIn = (selector: string) => new Set(rules.filter((r) => r.selector === selector).flatMap((r) => [...r.body.matchAll(/(--[\w-]+)\s*:\s*#/g)].map((m) => m[1])));

describe('лист письма не зависит от темы портала', () => {
  it('все цвета внутри листа редактора заданы светлыми', () => {
    const used = usedBy(/\.aw-doc\b/);
    expect(used).toContain('--crit-soft');
    expect([...used].filter((t) => !definedIn('.aw-doc').has(t))).toEqual([]);
  });

  it('печать: выделенные блоки светлые', () => {
    const used = usedBy(/\.aw-print div\[data-callout/);
    expect([...used].filter((t) => !definedIn('.aw-print').has(t))).toEqual([]);
  });
});
