// Синтетика задач для dev (1.16.0, задание п. 8): `npm run seed:demo -- --tasks 20000`.
// Пять вымышленных реестров «Синтетика · Сервис N» с выключенным правилом и системной цепочкой каждый —
// автозадачи по записям; остальное — ручные задачи; часть выполнена за последний год.
// Только dev: вызывается из seed-demo.ts после demoGuard (CLAUDE.md 3.8). Повторный запуск ничего не дублирует.
// Данных банка нет: CVE-2099-NNNNN, хосты srv-NN, вымышленные темы.
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { systemChainTitle } from '../src/modules/tasks/system-chains.js';
import { systemItemId } from '../src/modules/tasks/service.js';
import { systemUserId } from '../src/lib/system-user.js';
import { titleKey } from '../src/lib/title-key.js';
import { workUsersWhere } from '../src/lib/work-users.js';

export const SYNTH_PREFIX = 'Синтетика · Сервис';
export const SYNTH_REGISTERS = 5;
/** Доля автозадач (остальное — ручные) и выполненных среди всех. */
export const AUTO_SHARE = 0.6;
export const DONE_SHARE = 0.35;

const DAY = 86_400_000;
const MANUAL = [
  'Проверить права в АБС после увольнения', 'Разобрать письмо о подозрительной рассылке', 'Согласовать исключение DLP',
  'Пересмотреть доступ подрядчика', 'Подготовить отчёт по уязвимостям', 'Проверить журнал входов на сервере',
  'Обновить инструкцию по паролям', 'Провести проверку резервного копирования', 'Ответить на запрос аудита',
] as const;

/** Детерминированный генератор: одинаковые данные на каждом dev. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export type SynthPlan = { auto: number[]; manual: number; done: number };
/** Сколько автозадач на каждый реестр, ручных и выполненных — от общего числа. */
export function synthPlan(total: number): SynthPlan {
  const autoAll = Math.round(total * AUTO_SHARE);
  const per = Math.floor(autoAll / SYNTH_REGISTERS);
  const auto = Array.from({ length: SYNTH_REGISTERS }, (_, i) => per + (i < autoAll - per * SYNTH_REGISTERS ? 1 : 0));
  return { auto, manual: total - autoAll, done: Math.round(total * DONE_SHARE) };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function seedSyntheticTasks(prisma: PrismaClient, total: number, log: (s: string) => void = console.log): Promise<void> {
  if (await prisma.register.findFirst({ where: { name: { startsWith: SYNTH_PREFIX }, deletedAt: null } })) {
    log('Синтетика задач уже есть — пропускаю');
    return;
  }
  const rand = rng(20261218);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const people = (await prisma.user.findMany({ where: workUsersWhere(), select: { id: true } })).map((u) => u.id);
  const author = await prisma.user.findFirst({ where: { isActive: true, roles: { some: { role: { code: 'super_admin' } } } }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!author) throw new Error('нет активного супер-администратора — сначала create-admin');
  const statusKeys = ['new', 'assigned', 'work', 'review', 'done'] as const;
  const status = Object.fromEntries(await Promise.all(statusKeys.map(async (k) => [k, await systemItemId(prisma, 'task_statuses', k)] as const)));
  const prio = { normal: await systemItemId(prisma, 'task_priorities', 'normal'), high: await systemItemId(prisma, 'task_priorities', 'high') };
  const catRegister = await systemItemId(prisma, 'task_categories', 'register');
  const manualCats = (await prisma.catalogItem.findMany({ where: { catalog: { code: 'task_categories' }, systemKey: null, archivedAt: null, deletedAt: null }, select: { id: true } })).map((c) => c.id);
  const catManual = manualCats.length ? manualCats : [catRegister];
  const portal = await systemUserId(prisma);
  const plan = synthPlan(total);
  const now = Date.now();
  let doneLeft = plan.done;
  let doneBudget = total;

  /** Статус, исполнитель, срок и дата выполнения — по одному правилу для автозадач и ручных. */
  const shape = () => {
    const isDone = rand() * doneBudget-- < doneLeft;
    if (isDone) doneLeft--;
    const assignee = people.length && (isDone || rand() < 0.75) ? pick(people) : null;
    const key = isDone ? 'done' : !assignee ? 'new' : pick(['assigned', 'assigned', 'work', 'work', 'review'] as const);
    const created = new Date(now - Math.floor(rand() * 365) * DAY);
    const due = rand() < 0.9 ? new Date(Math.min(now + 90 * DAY, created.getTime() + Math.floor(rand() * 60 - 10) * DAY)) : null;
    const completedAt = isDone ? new Date(Math.min(now, created.getTime() + Math.floor(rand() * 40 + 1) * DAY)) : null;
    return {
      statusId: status[key] as string, assigneeId: key === 'new' ? null : assignee, dueDate: due ? new Date(iso(due)) : null,
      completedAt, createdAt: created, priorityId: rand() < 0.1 ? prio.high : prio.normal,
    };
  };

  for (let r = 0; r < SYNTH_REGISTERS; r++) {
    const name = `${SYNTH_PREFIX} ${r + 1}`;
    const n = plan.auto[r] ?? 0;
    await prisma.$transaction(async (tx) => {
      const reg = await tx.register.create({ data: { name, description: 'Вымышленные данные для замеров (seed:demo --tasks)', nextNumber: n + 1 } });
      const fTitle = await tx.registerField.create({ data: { registerId: reg.id, label: 'Наименование', type: 'text', sortOrder: 0, isTitle: true } });
      const fDue = await tx.registerField.create({ data: { registerId: reg.id, label: 'Срок', type: 'date', sortOrder: 1 } });
      const rule = await tx.registerAutomation.create({
        data: { registerId: reg.id, enabled: false, createdBy: author.id, condition: { kind: 'overdue', fieldId: fDue.id }, action: { eventType: 'notify', recipients: [{ kind: 'user', userId: author.id }] } },
      });
      const title = systemChainTitle({ type: 'register', name });
      const chain = await tx.taskChain.create({
        data: { title, titleKey: titleKey(title) ?? 'system', kind: 'system', sourceType: 'register', sourceId: reg.id, createdBy: portal },
      });
      for (let from = 0; from < n; from += 1000) {
        const size = Math.min(1000, n - from);
        const recs = Array.from({ length: size }, (_, i) => {
          const no = from + i + 1;
          const text = `CVE-2099-${String(10000 + r * 4000 + no).padStart(5, '0')} · libexample на srv-${String(no % 97).padStart(2, '0')}`;
          return { registerId: reg.id, number: no, values: { [fTitle.id]: text, [fDue.id]: iso(new Date(now + ((no % 60) - 20) * DAY)) }, searchText: text.toLowerCase() };
        });
        const made = await tx.registerRecord.createManyAndReturn({ data: recs, select: { id: true, number: true, searchText: true } });
        await tx.task.createMany({
          data: made.map((rec) => ({
            title: `Просрочен срок: ${recs[rec.number - from - 1]?.values[fTitle.id] as string}`, source: 'automation', recordId: rec.id, automationId: rule.id,
            categoryId: catRegister, chainId: chain.id, recipientLabel: null, ...shape(),
          })),
        });
      }
    }, { timeout: 600_000 });
    log(`${name}: ${n} автозадач`);
  }
  for (let from = 0; from < plan.manual; from += 1000) {
    const size = Math.min(1000, plan.manual - from);
    await prisma.task.createMany({
      data: Array.from({ length: size }, (_, i) => ({
        title: `${pick(MANUAL)} · синтетика ${from + i + 1}`, source: 'manual', categoryId: pick(catManual), createdBy: author.id, ...shape(),
      })),
    });
  }
  log(`Ручных задач: ${plan.manual}; выполненных за год: ${plan.done - doneLeft}`);
}
