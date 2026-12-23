import { describe, expect, it } from 'vitest';
import { activeCount, apiFilter, DEFAULT_LAYOUT, deleteView, EMPTY, isDefault, loadLast, loadLayout, loadMode, loadViews, parseFilters, plaques, quickViews, SAVED_MAX, saveLast, saveLayout, saveMode, saveView, sanitizeLayout, toggle, writeFilters } from './filters';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe('фильтры задач (1.16.0)', () => {
  it('адрес → фильтры → адрес без потерь; посторонние ключи остаются', () => {
    const p = new URLSearchParams(`task=${C}&v=mine&q=CVE-2099&src=${A},${B}&who=none,${C}&due=week&chainId=${A}&prio=${B}&sort=assignee&dir=desc&mode=board`);
    const f = parseFilters(p);
    expect(f).toMatchObject({ view: 'mine', q: 'CVE-2099', sources: [A, B], assignees: ['none', C], due: 'week', chainId: A, priorityId: B, sort: 'assignee', dir: 'desc' });
    const back = writeFilters(p, f);
    expect(parseFilters(back)).toEqual(f);
    expect(back.get('task')).toBe(C);
    expect(back.get('mode')).toBe('board');
  });

  it('прежние ссылки: ?overdue=1 — «Просроченные», ?category= — источник; мусор отбрасывается', () => {
    expect(parseFilters(new URLSearchParams(`overdue=1&category=${A}`))).toMatchObject({ view: 'overdue', sources: [A] });
    expect(parseFilters(new URLSearchParams('v=all&src=x,1&who=me&due=year&sort=evil'))).toEqual({ ...EMPTY, scope: 'all' });
    const n = writeFilters(new URLSearchParams(`overdue=1&category=${A}`), parseFilters(new URLSearchParams(`overdue=1&category=${A}`)));
    expect(n.toString()).toBe(`v=overdue&src=${A}&scope=all`);
  });

  it('фильтр для API, число выбранных, плашки', () => {
    const f = { ...EMPTY, view: 'review' as const, sources: [A], assignees: ['none'], due: 'today' as const };
    expect(apiFilter(f, true)).toEqual({ scope: 'work', module: undefined, nodeId: undefined, archived: false, view: 'review', q: undefined, sources: [A], assignees: ['none'], due: 'today', chainId: undefined, automationId: undefined, priorityId: undefined, group: true });
    expect(activeCount(f)).toBe(3);
    expect(isDefault(EMPTY)).toBe(true);
    expect(isDefault(f)).toBe(false);
    const names = { source: () => 'Почта', person: () => 'Иванов И.', chain: () => 'Ц', automation: () => 'П', priority: () => 'Высокий', status: () => 'Выполнено' };
    const pl = plaques(f, names);
    expect(pl.map((x) => x.label)).toEqual(['Источник: Почта', 'Без исполнителя', 'Срок: Сегодня']);
    expect(pl[0]?.without.sources).toEqual([]);
    expect(pl[2]?.without.due).toBe('');
    expect(toggle([A], B)).toEqual([A, B]);
    expect(toggle([A, B], A)).toEqual([B]);
  });

  it('последний набор и режим — в localStorage; испорченная запись не ломает страницу', () => {
    const s = mem();
    saveLast('u1', { ...EMPTY, view: 'mine', q: 'CVE-2099', archived: true }, s);
    expect(loadLast('u1', s)?.view).toBe('mine');
    expect(loadLast('u1', s)?.q).toBe('');
    expect(loadLast('u1', s)?.archived).toBe(false);
    expect(loadLast('u2', s)).toBeNull();
    s.setItem('ibportal.tasks.last.u3', '{сломано');
    expect(loadLast('u3', s)).toBeNull();
    s.setItem('ibportal.tasks.last.u4', JSON.stringify({ scope: 'work', view: 'hack', sources: ['x'] }));
    expect(loadLast('u4', s)).toEqual(EMPTY);
    expect(loadMode(s)).toBe('list');
    saveMode('board', s);
    expect(loadMode(s)).toBe('board');
  });

  it('сохранённые виды: по пользователю, то же имя заменяет, не больше 20', () => {
    const s = mem();
    saveView('u1', 'Мои срочные', { ...EMPTY, view: 'mine', due: 'today' }, 'list', s);
    saveView('u1', 'мои СРОЧНЫЕ', { ...EMPTY, view: 'mine', due: 'week' }, 'board', s);
    const list = loadViews('u1', s);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'мои СРОЧНЫЕ', mode: 'board', filters: { due: 'week' } });
    expect(loadViews('u2', s)).toEqual([]);
    expect(() => saveView('u1', '  ', EMPTY, 'list', s)).toThrow('Введите название');
    for (let i = 1; i < SAVED_MAX; i++) saveView('u1', `Вид ${i}`, EMPTY, 'list', s);
    expect(() => saveView('u1', 'Лишний', EMPTY, 'list', s)).toThrow(`не больше ${SAVED_MAX}`);
    const first = loadViews('u1', s)[0];
    expect(deleteView('u1', first?.id ?? '', s)).toHaveLength(SAVED_MAX - 1);
  });

  it('разделы (1.18.0): чистая страница — «Задачи»; ссылка и вид без раздела — все; последний набор без раздела не восстанавливается', () => {
    const scope = (qs: string) => parseFilters(new URLSearchParams(qs)).scope;
    expect(scope('')).toBe('work');
    expect(scope(`task=${A}&mode=board`)).toBe('work');
    expect(scope('v=overdue')).toBe('all');
    expect(scope('scope=modules&module=mail')).toBe('modules');
    expect(scope('scope=evil')).toBe('all');
    expect(writeFilters(new URLSearchParams(), EMPTY).toString()).toBe('');
    // Выбранный в «Задачах» вид остаётся в «Задачах» после перезагрузки.
    expect(parseFilters(writeFilters(new URLSearchParams(), { ...EMPTY, view: 'mine' }))).toEqual({ ...EMPTY, view: 'mine' });
    const s = mem();
    s.setItem('ibportal.tasks.views.u1', JSON.stringify([{ id: 'v1', name: 'Старый', filters: { view: 'mine' }, mode: 'list' }]));
    expect(loadViews('u1', s)[0]?.filters).toMatchObject({ scope: 'all', view: 'mine' });
    s.setItem('ibportal.tasks.last.u1', JSON.stringify({ view: 'overdue' }));
    expect(loadLast('u1', s)).toBeNull();
    expect(quickViews('work', true).map((v) => v.key)).toEqual(['', 'mine', 'operplan', 'unassigned', 'overdue', 'review']);
    expect(quickViews('work', false).map((v) => v.key)).not.toContain('operplan');
    expect(quickViews('vulns', true).map((v) => v.label)).toEqual(['Все', 'Мои', 'Не назначенные', 'Просроченные', 'Эскалации п. 7.4']);
  });

  it('столбцы и плотность: мусор отбрасывается, «Задача» не выбирается, вид хранит раскладку', () => {
    expect(sanitizeLayout({ cols: ['due', 'чужое', 'number'], density: 'x' })).toEqual({ cols: ['number', 'due'], density: 'normal' });
    expect(sanitizeLayout(null)).toEqual(DEFAULT_LAYOUT);
    const s = mem();
    saveLayout('u1', { cols: ['due'], density: 'compact' }, s);
    expect(loadLayout('u1', s)).toEqual({ cols: ['due'], density: 'compact' });
    const views = saveView('u1', 'Плотно', { ...EMPTY }, 'list', s, { cols: ['status'], density: 'compact' });
    expect(loadViews('u1', s)[0]?.layout).toEqual({ cols: ['status'], density: 'compact' });
    expect(views).toHaveLength(1);
  });
});
