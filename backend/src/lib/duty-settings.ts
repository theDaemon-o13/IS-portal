// Настройки раздела «Дежурство SOC» (1.15.0, docs/specs/duty.md, п. 10): app_settings duty.form и duty.rules.
// Тексты формы — данные, а не код (ADR-0054). Seed пишет исправленное таджикское написание с вымышленной
// организацией; реальные тексты вводятся на проде в настройках раздела.
import { z } from 'zod';
import type { Db } from './db.js';

export const DUTY_FORM_KEY = 'duty.form';
export const DUTY_RULES_KEY = 'duty.rules';

const text = (max: number) => z.string().trim().max(max);

export const dutyFormSchema = z.object({
  title: text(300),
  approveCaption: text(100),
  approverTitle: text(300),
  colNumber: text(40),
  colName: text(60),
  colPosition: text(60),
  colShift: text(60),
  colDays: text(60),
  preparedCaption: text(100),
  acquaintedCaption: text(200),
  defaultPosition: text(120),
  months: z.array(text(40)).length(12),
});
export type DutyForm = z.infer<typeof dutyFormSchema>;

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const dutyRulesSchema = z.object({
  minRestHours: z.number().int().min(0).max(96),
  nightFrom: z.string().regex(HM),
  nightTo: z.string().regex(HM),
  monitor: z.boolean(),
});
export type DutyRules = z.infer<typeof dutyRulesSchema>;

export const DEFAULT_DUTY_FORM: DutyForm = {
  title: 'ҶАДВАЛИ НАВБАТДОРИИ МАЪМУРИ БЕХАТАРИИ ИТТИЛООТИ ҶСП "НАМУНА"',
  approveCaption: '"Тасдиқ мекунам"',
  approverTitle: 'Раиси Раёсати ҶСП "Намуна"',
  colNumber: '№',
  colName: 'Ном ва насаб',
  colPosition: 'Вазифа',
  colShift: 'Вақти шабонарӯз',
  colDays: 'РӮЗҲОИ МОҲ',
  preparedCaption: 'ТАЙЁР КАРД:',
  acquaintedCaption: 'Бо ҷадвали навбатдорӣ шинос шудам:',
  defaultPosition: 'Мутахассиси навбатдор',
  months: ['январ', 'феврал', 'март', 'апрел', 'май', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'],
};

export const DEFAULT_DUTY_RULES: DutyRules = { minRestHours: 24, nightFrom: '22:00', nightTo: '06:00', monitor: true };

/** Значение настройки: сохранённое поверх значений по умолчанию; нечитаемое — значения по умолчанию. */
async function read<T extends object>(db: Db, key: string, schema: z.ZodType<T>, defaults: T): Promise<{ value: T; version: number }> {
  const row = await db.appSetting.findUnique({ where: { key } });
  if (!row) return { value: defaults, version: 0 };
  const merged = schema.safeParse({ ...defaults, ...(row.value as object) });
  return { value: merged.success ? merged.data : defaults, version: row.version };
}

export const readDutyForm = (db: Db) => read(db, DUTY_FORM_KEY, dutyFormSchema, DEFAULT_DUTY_FORM);
export const readDutyRules = (db: Db) => read(db, DUTY_RULES_KEY, dutyRulesSchema, DEFAULT_DUTY_RULES);
