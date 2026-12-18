import { describe, expect, it } from 'vitest';
import { dayTitle, plural, quickAction, vulnTotals } from './logic';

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
  it('уязвимости — сумма по узлам', () => {
    expect(vulnTotals([{ overdue: 2, soon: 1 }, { overdue: 0, soon: 4 }])).toEqual({ overdue: 2, soon: 5 });
  });
});
