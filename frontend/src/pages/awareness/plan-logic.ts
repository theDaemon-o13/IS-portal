import type { PlanItem } from '../../api/awareness';

export const PLAN_KIND: Record<PlanItem['kind'], string> = { planned: 'Плановая рассылка', urgent: 'Срочная рассылка', test: 'Тест INDIGO' };

/** 12 списков по месяцам; порядок внутри — как пришёл (по дате). */
export function byMonth(items: readonly PlanItem[]): PlanItem[][] {
  const out: PlanItem[][] = Array.from({ length: 12 }, () => []);
  for (const i of items) out[Number(i.date.slice(5, 7)) - 1]?.push(i);
  return out;
}

export const planTone = (i: PlanItem) => `${i.state === 'late' ? 'late' : i.kind}${i.state === 'planned' ? ' ahead' : ''}`;

export function stateText(i: PlanItem): string {
  if (i.kind === 'test') return `${i.attempts ?? 0} чел.${i.average === null ? '' : `, в среднем ${String(i.average).replace('.', ',')}%`}`;
  if (i.state === 'late') return 'не отправлена в срок';
  return i.state === 'done' ? 'отправлена' : 'по плану';
}
