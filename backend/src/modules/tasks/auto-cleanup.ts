// «Очистка автозадач реестров» (1.17.0, ADR-0057): автозадачи, накопленные до правила «одна активная на запись».
// Только по кнопке: предпросмотр по цепочкам, подтверждение вводом числа, применение одной транзакцией. Миграция и
// seed задачи не трогают. Не трогаются: назначенные (взятые) задачи — они в отдельном списке; эскалации по открытым
// записям; ручные, выполненные и архивные; отвязанные от системной цепочки. Повторный запуск ничего не находит.
// Право — как у «Найти цепочки»: tasks.assign или settings.manage.
import { createHash } from 'node:crypto';
import { chunks } from '../../lib/bulk.js';
import { BULK_TX, withTx, type Db } from '../../lib/db.js';
import { badRequest, conflict } from '../../lib/errors.js';
import type { Values } from '../../lib/register-values.js';
import { isClosed, loadRegister, type RegisterDef } from '../registers/definition.js';
import { auditSettings } from '../settings/common.js';
import { activeAutoTaskWhere, archiveAutoTasks, lineOfAction, type ArchiveReason, type AutoArchiveItem } from './auto-rules.js';
import { assertAllowed } from './chain-discover.js';
import { visibleTasksWhere } from './chains.js';
import type { TaskActor } from './flow.js';
import type { SourceType } from './system-chains.js';

/** Назначенных задач в списке «не тронутся» (остальные — числом). */
export const TAKEN_LIST_MAX = 200;

export interface CleanupChain {
  chain: { id: string; number: number; title: string; sourceType: string | null };
  active: number;
  recordClosed: number;
  recordArchived: number;
  duplicates: number;
  /** Останется активных после очистки. */
  remain: number;
  /** Из оставшихся — назначенные (не трогаются). */
  taken: number;
  /** sha256 состава «id:причина»: применение сверяет его с предпросмотром. */
  fingerprint: string;
}
interface Plan {
  chains: (CleanupChain & { items: AutoArchiveItem[] })[];
  taken: { id: string; number: number; title: string; assignee: string; chainNumber: number; recordState: 'open' | 'closed' | 'archived' }[];
}

async function recordStates(db: Db, ids: readonly string[]): Promise<Map<string, 'open' | 'closed' | 'archived'>> {
  const regs = new Map<string, RegisterDef>();
  const out = new Map<string, 'open' | 'closed' | 'archived'>();
  for (const part of chunks([...new Set(ids)], 1000)) {
    // Удалённые записи (корзина) — вне очистки: восстановление вернёт запись вместе с её задачами.
    for (const r of await db.registerRecord.findMany({ where: { id: { in: part }, deletedAt: null, register: { deletedAt: null } }, select: { id: true, registerId: true, values: true, archivedAt: true } })) {
      let reg = regs.get(r.registerId);
      if (!reg) regs.set(r.registerId, reg = await loadRegister(db, r.registerId));
      out.set(r.id, r.archivedAt ? 'archived' : isClosed(reg, r.values as Values) ? 'closed' : 'open');
    }
  }
  return out;
}

async function buildPlan(db: Db, actor: TaskActor): Promise<Plan> {
  const rows = await db.task.findMany({
    where: { AND: [visibleTasksWhere(actor), activeAutoTaskWhere, { recordId: { not: null } }] },
    select: {
      id: true, number: true, title: true, dueDate: true, recordId: true, assigneeId: true, assignee: { select: { fullName: true } },
      automation: { select: { action: true } }, chain: { select: { id: true, number: true, title: true, sourceType: true } },
    },
    orderBy: { number: 'asc' },
  });
  const states = await recordStates(db, rows.map((r) => r.recordId as string));
  const reasons = new Map<string, ArchiveReason>();
  const free = new Map<string, typeof rows>();
  for (const t of rows) {
    const state = states.get(t.recordId as string);
    if (!state || t.assigneeId) continue;
    if (state !== 'open') reasons.set(t.id, state === 'closed' ? 'record_closed' : 'record_archived');
    else if (lineOfAction(t.automation?.action) === 'work') free.set(t.recordId as string, [...(free.get(t.recordId as string) ?? []), t]);
  }
  // Дубли линии исполнения: остаётся ближайшая по сроку, при равенстве — более ранняя (меньший номер).
  const due = (t: { dueDate: Date | null }) => t.dueDate?.getTime() ?? Number.POSITIVE_INFINITY;
  for (const list of free.values()) {
    for (const t of [...list].sort((a, b) => (due(a) === due(b) ? a.number - b.number : due(a) < due(b) ? -1 : 1)).slice(1)) reasons.set(t.id, 'cleanup_duplicate');
  }
  const byChain = new Map<string, Plan['chains'][number]>();
  const taken: Plan['taken'] = [];
  for (const t of rows) {
    if (!t.chain) continue;
    let c = byChain.get(t.chain.id);
    if (!c) byChain.set(t.chain.id, c = { chain: t.chain, active: 0, recordClosed: 0, recordArchived: 0, duplicates: 0, remain: 0, taken: 0, fingerprint: '', items: [] });
    c.active++;
    if (t.assigneeId) {
      c.taken++;
      taken.push({ id: t.id, number: t.number, title: t.title, assignee: t.assignee?.fullName ?? '', chainNumber: t.chain.number, recordState: states.get(t.recordId as string) ?? 'open' });
    }
    const reason = reasons.get(t.id);
    if (!reason) {
      c.remain++;
      continue;
    }
    c.items.push({ id: t.id, number: t.number, title: t.title, assigneeId: null, reason });
    if (reason === 'record_closed') c.recordClosed++;
    else if (reason === 'record_archived') c.recordArchived++;
    else c.duplicates++;
  }
  const chainsOut = [...byChain.values()];
  for (const c of chainsOut) c.fingerprint = createHash('sha256').update(c.items.map((i) => `${i.id}:${i.reason}`).sort().join(',')).digest('hex');
  chainsOut.sort((a, b) => b.items.length - a.items.length || a.chain.number - b.chain.number);
  return { chains: chainsOut, taken };
}

/** Предпросмотр: что уйдёт в архив по каждой цепочке и что останется. Ничего не меняет. */
export async function cleanupPreview(db: Db, actor: TaskActor, only?: SourceType) {
  assertAllowed(actor);
  const all = await buildPlan(db, actor);
  const chainsOf = only ? all.chains.filter((c) => c.chain.sourceType === only) : all.chains;
  const numbers = new Set(chainsOf.map((c) => c.chain.number));
  const p: Plan = { chains: chainsOf, taken: all.taken.filter((t) => numbers.has(t.chainNumber)) };
  const sum = (f: (c: Plan['chains'][number]) => number) => p.chains.reduce((s, c) => s + f(c), 0);
  return {
    chains: p.chains.map(({ items: _i, ...c }) => c),
    active: sum((c) => c.active),
    archive: sum((c) => c.items.length),
    remain: sum((c) => c.remain),
    taken: p.taken.slice(0, TAKEN_LIST_MAX),
    takenTotal: p.taken.length,
  };
}

export interface CleanupInput {
  /** Цепочки, которые чистятся, — как в предпросмотре. */
  expected: readonly { chainId: string; fingerprint: string }[];
  /** Число, введённое в окне подтверждения: сколько задач уйдёт в архив. */
  confirm: number;
}

/** Применение выбранных цепочек одной транзакцией. Состав разошёлся с предпросмотром — 409, не меняется ничего. */
export async function cleanupApply(db: Db, actor: TaskActor, input: CleanupInput) {
  assertAllowed(actor);
  if (!input.expected.length) throw badRequest('NOTHING_SELECTED', 'Выберите хотя бы одну цепочку');
  return withTx(db, async (tx) => {
    const byId = new Map((await buildPlan(tx, actor)).chains.map((c) => [c.chain.id, c]));
    const changed = () => conflict('BULK_CHANGED', 'После предпросмотра задачи изменились. Обновите предпросмотр');
    const picked = [...new Map(input.expected.map((e) => [e.chainId, e])).values()].map((e) => {
      const c = byId.get(e.chainId);
      if (!c || c.fingerprint !== e.fingerprint) throw changed();
      return c;
    });
    const items = picked.flatMap((c) => c.items);
    if (!items.length) throw badRequest('NOTHING_SELECTED', 'Убирать нечего');
    if (input.confirm !== items.length) throw badRequest('CONFIRM_NUMBER', `Введите число задач, которые уйдут в архив: ${items.length}`);
    if (await archiveAutoTasks(tx, items, { actor, via: 'cleanup' }) !== items.length) throw changed();
    const count = (r: ArchiveReason) => items.filter((i) => i.reason === r).length;
    const result = { archived: items.length, recordClosed: count('record_closed'), recordArchived: count('record_archived'), duplicates: count('cleanup_duplicate') };
    await auditSettings(tx, actor, {
      action: 'tasks.auto_cleanup', entity: 'task_chain', entityId: 'auto_cleanup',
      summary: `Очистка автозадач реестров: в архив ${result.archived} — по закрытым записям ${result.recordClosed}, по архивным ${result.recordArchived}, дублей ${result.duplicates}`,
      after: { ...result, chains: picked.map((c) => ({ number: c.chain.number, archived: c.items.length, remain: c.remain })) },
    });
    return result;
  }, BULK_TX);
}
