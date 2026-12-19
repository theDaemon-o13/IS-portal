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

export interface VulnGroupRow { id: string; name: string; overdue: number; soon: number; later: number; notHanded: number }

/**
 * «Сроки уязвимостей» по группам: просрочено · ≤ 7 дн · позже (срок идёт) и отдельно «не передано ИКТ» (срока нет).
 * Узлы — из /vulns/groups, числа — из /vulns/overview. Группы без открытых записей и скрытые не показываются.
 */
export function vulnByGroup(
  groups: readonly { id: string; name: string; hidden?: boolean; nodes: readonly { id: string }[] }[],
  stats: readonly { nodeId: string; open: number; overdue: number; soon: number; notHandedOver: number }[],
): VulnGroupRow[] {
  const byNode = new Map(stats.map((s) => [s.nodeId, s]));
  return groups
    .filter((g) => !g.hidden)
    .map((g) => {
      const r: VulnGroupRow = { id: g.id, name: g.name, overdue: 0, soon: 0, later: 0, notHanded: 0 };
      for (const n of g.nodes) {
        const s = byNode.get(n.id);
        if (!s) continue;
        r.overdue += s.overdue;
        r.soon += s.soon;
        r.notHanded += s.notHandedOver;
        r.later += Math.max(0, s.open - s.overdue - s.soon - s.notHandedOver);
      }
      return r;
    })
    .filter((r) => r.overdue + r.soon + r.later + r.notHanded > 0)
    .sort((a, b) => b.overdue - a.overdue || b.soon - a.soon || a.name.localeCompare(b.name, 'ru'));
}
