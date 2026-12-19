import { describe, expect, it } from 'vitest';
import { dayTitle, plural, quickAction, vulnByGroup } from './logic';

const cols = [
  { id: 'n', systemKey: 'new', commentForward: false, commentReturn: false },
  { id: 'a', systemKey: 'assigned', commentForward: false, commentReturn: false },
  { id: 'w', systemKey: 'work', commentForward: false, commentReturn: true },
  { id: 'r', systemKey: 'review', commentForward: true, commentReturn: false },
  { id: 'd', systemKey: 'done', commentForward: false, commentReturn: false },
];
const st = (id: string, systemKey: string) => ({ id, value: id, color: null, systemKey });

describe('«Мой день» (1.16.0)', () => {
  it('заголовок — день недели и дата', () => {
    expect(dayTitle('2026-12-18')).toBe('Пятница, 18 декабря');
  });
  it('склонение', () => {
    expect([1, 2, 5, 11, 21, 22, 112].map((n) => plural(n, 'задача', 'задачи', 'задач'))).toEqual(['задача', 'задачи', 'задач', 'задач', 'задача', 'задачи', 'задач']);
  });
  it('быстрая кнопка — только действие без обязательного комментария', () => {
    expect(quickAction({ status: st('a', 'assigned'), actions: ['start'] }, cols)).toEqual({ action: 'start', label: 'Взять в работу' });
    // «Отправить на проверку» ведёт в колонку с комментарием вперёд — открываем карточку.
    expect(quickAction({ status: st('w', 'work'), actions: ['submit'] }, cols)).toBeNull();
    expect(quickAction({ status: st('w', 'work'), actions: [] }, cols)).toBeNull();
  });
  it('сроки уязвимостей по группам: позже = открыто − просрочено − ≤ 7 дн − не передано; пустые и скрытые не видны', () => {
    const groups = [
      { id: 'a', name: 'Группа А', nodes: [{ id: 'n1' }, { id: 'n2' }] },
      { id: 'b', name: 'Группа Б', nodes: [{ id: 'n3' }] },
      { id: 'c', name: 'Без группы', hidden: true, nodes: [{ id: 'n4' }] },
      { id: 'd', name: 'Пустая', nodes: [{ id: 'n5' }] },
    ];
    const stats = [
      { nodeId: 'n1', open: 10, overdue: 2, soon: 3, notHandedOver: 1 },
      { nodeId: 'n2', open: 4, overdue: 0, soon: 0, notHandedOver: 0 },
      { nodeId: 'n3', open: 6, overdue: 5, soon: 1, notHandedOver: 0 },
      { nodeId: 'n4', open: 9, overdue: 9, soon: 0, notHandedOver: 0 },
      { nodeId: 'n5', open: 0, overdue: 0, soon: 0, notHandedOver: 0 },
    ];
    expect(vulnByGroup(groups, stats)).toEqual([
      { id: 'b', name: 'Группа Б', overdue: 5, soon: 1, later: 0, notHanded: 0 },
      { id: 'a', name: 'Группа А', overdue: 2, soon: 3, later: 8, notHanded: 1 },
    ]);
  });
});
