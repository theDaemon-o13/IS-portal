// «Мой день» (1.16.0): подписи и сводки без DOM — проверяются vitest.
import type { Task } from '../../api/tasks';
import { ACTION_LABEL, actionNeedsComment, type ProcessAction, type StatusFlags } from '../tasks/logic';

/** «Пятница, 18 декабря» — заголовок страницы по дате портала (YYYY-MM-DD, без часового пояса браузера). */
export function dayTitle(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const s = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Склонение: 1 задача, 2 задачи, 5 задач. */
export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/**
 * Кнопка в строке: первое действие процесса, которое делается одним щелчком (без обязательного комментария).
 * Нужен комментарий или действий нет — null, строка открывает карточку. Решает всё равно backend.
 */
export function quickAction(t: Pick<Task, 'status' | 'actions'>, statuses: readonly StatusFlags[]): { action: ProcessAction; label: string } | null {
  for (const a of t.actions) {
    if (!actionNeedsComment(statuses, t, a)) return { action: a, label: ACTION_LABEL[a] };
  }
  return null;
}

/** Уязвимости по всем узлам: просрочено и срок в ближайшие 7 дней. */
export function vulnTotals(nodes: readonly { overdue: number; soon: number }[]): { overdue: number; soon: number } {
  return nodes.reduce((s, n) => ({ overdue: s.overdue + n.overdue, soon: s.soon + n.soon }), { overdue: 0, soon: 0 });
}
