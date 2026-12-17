// Настройки раздела (duty.manage): тексты формы, правила, шаблоны ротации. Справочник «Смены SOC» — settings.manage.
import { withTx, type Db } from '../../lib/db.js';
import {
  DUTY_FORM_KEY, DUTY_RULES_KEY, dutyFormSchema, dutyRulesSchema, readDutyForm, readDutyRules, type DutyForm, type DutyRules,
} from '../../lib/duty-settings.js';
import { formatHm, minutesToTimeColumn, parseHm, shiftHours, timeColumnToMinutes } from '../../lib/duty-time.js';
import { badRequest, conflict, notFound, versionConflict } from '../../lib/errors.js';
import { auditSettings, type Actor } from '../settings/common.js';
import { templateRests } from './generator.js';
import type { Step } from './model.js';
import { assertSteps, loadShifts, shiftOf } from './service.js';

export async function getSettings(db: Db) {
  const [form, rules] = await Promise.all([readDutyForm(db), readDutyRules(db)]);
  return { form: form.value, formVersion: form.version, rules: rules.value, rulesVersion: rules.version };
}

async function save(db: Db, actor: Actor, key: string, value: object, version: number, label: string, before: object) {
  await withTx(db, async (tx) => {
    const row = await tx.appSetting.findUnique({ where: { key } });
    if ((row?.version ?? 0) !== version) throw versionConflict();
    if (row) await tx.appSetting.update({ where: { key }, data: { value, version: { increment: 1 } } });
    else await tx.appSetting.create({ data: { key, value } });
    await auditSettings(tx, actor, { action: 'duty.settings.updated', entity: 'app_setting', entityId: key, summary: `Дежурство SOC: изменены ${label}`, before: before as Record<string, unknown>, after: value as Record<string, unknown> });
  });
}

export async function setForm(db: Db, actor: Actor, input: { form: DutyForm; version: number }) {
  const form = dutyFormSchema.parse(input.form);
  await save(db, actor, DUTY_FORM_KEY, form, input.version, 'тексты формы', (await readDutyForm(db)).value);
  return getSettings(db);
}

export async function setRules(db: Db, actor: Actor, input: { rules: DutyRules; version: number }) {
  const rules = dutyRulesSchema.parse(input.rules);
  await save(db, actor, DUTY_RULES_KEY, rules, input.version, 'правила', (await readDutyRules(db)).value);
  return getSettings(db);
}

// ---------------------------------------------------------------- шаблоны ротации

export async function listTemplates(db: Db, includeArchived = false) {
  const [rows, shifts] = await Promise.all([
    db.dutyRotationTemplate.findMany({ where: includeArchived ? {} : { archivedAt: null }, orderBy: [{ systemKey: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }] }),
    loadShifts(db).then((r) => r.map(shiftOf)),
  ]);
  return {
    items: rows.map((t) => ({
      id: t.id, name: t.name, steps: t.steps as Step[], system: t.systemKey !== null, archived: t.archivedAt !== null, version: t.version,
      rests: templateRests(t.steps as Step[], shifts).map((r) => r.hours),
    })),
  };
}

export async function createTemplate(db: Db, actor: Actor, input: { name: string; steps: Step[] }) {
  const shifts = (await loadShifts(db)).map(shiftOf);
  assertSteps(input.steps, shifts);
  const name = input.name.trim();
  if (!name) throw badRequest('NAME_REQUIRED', 'Назовите шаблон');
  const t = await withTx(db, async (tx) => {
    const row = await tx.dutyRotationTemplate.create({ data: { name, steps: input.steps, createdBy: actor.id } });
    await auditSettings(tx, actor, { action: 'duty.template.created', entity: 'duty_rotation_template', entityId: row.id, summary: `Шаблон ротации «${name}»: ${input.steps.map((s) => s ?? '—').join(', ')}`, after: { name, steps: input.steps } });
    return row;
  });
  return { id: t.id };
}

export async function updateTemplate(db: Db, actor: Actor, id: string, input: { name?: string; archived?: boolean; version: number }) {
  await withTx(db, async (tx) => {
    const t = await tx.dutyRotationTemplate.findUnique({ where: { id } });
    if (!t) throw notFound('Шаблон');
    if (t.version !== input.version) throw versionConflict();
    if (t.systemKey && input.archived) throw conflict('SYSTEM_TEMPLATE', 'Системный шаблон в архив не отправляется');
    const data = {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.archived !== undefined ? { archivedAt: input.archived ? new Date() : null } : {}),
    };
    if (data.name === '') throw badRequest('NAME_REQUIRED', 'Назовите шаблон');
    await tx.dutyRotationTemplate.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
    await auditSettings(tx, actor, { action: 'duty.template.updated', entity: 'duty_rotation_template', entityId: id, summary: `Шаблон ротации «${data.name ?? t.name}»${input.archived === true ? ': в архив' : input.archived === false ? ': из архива' : ': переименован'}`, before: { name: t.name, archived: t.archivedAt !== null }, after: { name: data.name ?? t.name, archived: input.archived ?? t.archivedAt !== null } });
  });
  return listTemplates(db, true);
}

// ---------------------------------------------------------------- справочник «Смены SOC» (settings.manage)

export async function listShiftTypes(db: Db, includeArchived = true) {
  const [rows, used, rules] = await Promise.all([
    loadShifts(db, { includeArchived }),
    db.dutyAssignment.groupBy({ by: ['shiftTypeId'], _count: { _all: true } }),
    readDutyRules(db),
  ]);
  const usedBy = new Map(used.map((u) => [u.shiftTypeId, u._count._all]));
  const night = { from: parseHm(rules.value.nightFrom), to: parseHm(rules.value.nightTo) };
  return {
    items: rows.map((r) => {
      const s = shiftOf(r);
      return {
        id: r.id, code: r.code, letter: r.letter, name: r.name, formName: r.formName, formCaption: r.formCaption,
        startsAt: formatHm(timeColumnToMinutes(r.startsAt)), endsAt: formatHm(timeColumnToMinutes(r.endsAt)),
        required: r.required, sortOrder: r.sortOrder, archived: r.archivedAt !== null, version: r.version,
        ...shiftHours(s, night), used: usedBy.get(r.id) ?? 0,
      };
    }),
  };
}

export interface ShiftTypeInput {
  code: string;
  letter: string;
  name: string;
  formName: string;
  formCaption: string;
  startsAt: string;
  endsAt: string;
  required: boolean;
}

function validate(i: Omit<ShiftTypeInput, 'code'>) {
  if (i.startsAt === i.endsAt) throw badRequest('BAD_TIMES', 'Начало и конец смены совпадают');
  if ([...i.letter.trim()].length !== 1) throw badRequest('BAD_LETTER', 'Буква смены — один символ');
  if (!i.name.trim()) throw badRequest('NAME_REQUIRED', 'Назовите смену');
}

export async function createShiftType(db: Db, actor: Actor, input: ShiftTypeInput) {
  validate(input);
  const code = input.code.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(code)) throw badRequest('BAD_CODE', 'Код — латиницей, цифрами и «_», с буквы');
  return withTx(db, async (tx) => {
    if (await tx.dutyShiftType.findUnique({ where: { code } })) throw conflict('DUPLICATE', `Смена с кодом «${code}» уже есть`);
    const max = await tx.dutyShiftType.aggregate({ _max: { sortOrder: true } });
    const row = await tx.dutyShiftType.create({
      data: {
        code, letter: input.letter.trim(), name: input.name.trim(), formName: input.formName.trim(), formCaption: input.formCaption,
        startsAt: minutesToTimeColumn(parseHm(input.startsAt)), endsAt: minutesToTimeColumn(parseHm(input.endsAt)), required: input.required,
        sortOrder: (max._max.sortOrder ?? 0) + 1,
      },
    });
    await auditSettings(tx, actor, { action: 'catalog.duty_shift.created', entity: 'duty_shift_type', entityId: row.id, summary: `Смены SOC: добавлена «${row.name}» ${input.startsAt}–${input.endsAt}`, after: { ...input, code } });
    return { id: row.id };
  });
}

export async function updateShiftType(db: Db, actor: Actor, id: string, input: Partial<Omit<ShiftTypeInput, 'code'>> & { archived?: boolean; version: number }) {
  await withTx(db, async (tx) => {
    const row = await tx.dutyShiftType.findUnique({ where: { id } });
    if (!row) throw notFound('Смена');
    if (row.version !== input.version) throw versionConflict();
    const cur = {
      letter: row.letter, name: row.name, formName: row.formName, formCaption: row.formCaption, required: row.required,
      startsAt: formatHm(timeColumnToMinutes(row.startsAt)), endsAt: formatHm(timeColumnToMinutes(row.endsAt)),
    };
    const next = { ...cur, ...Object.fromEntries(Object.entries(input).filter(([k, v]) => v !== undefined && k in cur)) } as typeof cur;
    validate(next);
    const used = await tx.dutyAssignment.count({ where: { shiftTypeId: id } });
    // Время используемой смены не меняется: часы утверждённых графиков считаются по справочнику.
    if (used && (next.startsAt !== cur.startsAt || next.endsAt !== cur.endsAt)) {
      throw conflict('SHIFT_IN_USE', `Смена стоит в графиках (${used}) — время не меняется. Отправьте её в архив и заведите новую`);
    }
    await tx.dutyShiftType.update({
      where: { id },
      data: {
        letter: next.letter.trim(), name: next.name.trim(), formName: next.formName.trim(), formCaption: next.formCaption, required: next.required,
        startsAt: minutesToTimeColumn(parseHm(next.startsAt)), endsAt: minutesToTimeColumn(parseHm(next.endsAt)),
        ...(input.archived !== undefined ? { archivedAt: input.archived ? new Date() : null } : {}),
        version: { increment: 1 },
      },
    });
    await auditSettings(tx, actor, {
      action: 'catalog.duty_shift.updated', entity: 'duty_shift_type', entityId: id,
      summary: `Смены SOC: «${next.name}»${input.archived === true ? ' — в архив' : input.archived === false ? ' — из архива' : ' изменена'}`,
      before: { ...cur, archived: row.archivedAt !== null }, after: { ...next, archived: input.archived ?? row.archivedAt !== null },
    });
  });
  return listShiftTypes(db);
}
