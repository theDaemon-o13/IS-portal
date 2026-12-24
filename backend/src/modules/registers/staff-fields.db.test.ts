// «Сотрудник ИБ» и «Сотрудник другой структуры» (ADR-0060): справочник, запись, Excel, поиск, смена типа поля.
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { expectCode, inTx, lastAudit, makeUser, must, type Tx } from '../../test/db.js';
import { makeRegister, type Fixture } from '../../test/registers-fixture.js';
import * as catalogs from '../catalogs/service.js';
import { widgetData } from '../dashboard/service.js';
import * as excel from './excel.service.js';
import * as records from './records.service.js';
import * as structure from './structure.service.js';

const STAFF = 'external_staff';
const person = (tx: Tx, x: Fixture, value: string, orgUnit: string, position?: string) => catalogs.createItem(tx, x.actor, STAFF, { value, orgUnit, position });
async function addField(tx: Tx, x: Fixture, input: Parameters<typeof structure.addField>[3]) {
  return must((await structure.addField(tx, x.actor, x.reg.id, input)).fields.find((f) => f.label === input.label));
}
const version = async (x: Fixture, id: string) => must((await x.reload()).fields.find((f) => f.id === id)).version;

describe('справочник «Сотрудники других структур»', () => {
  it('ФИО и структура обязательны; однофамильцы — в разных структурах; по алфавиту; у других справочников этих полей нет', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const a = await person(tx, x, ' Петров  Пётр ', 'Казначейство', 'Аналитик');
      expect(a).toMatchObject({ value: 'Петров Пётр', orgUnit: 'Казначейство', position: 'Аналитик' });
      expect((await lastAudit(tx)).diff).toMatchObject({ after: { orgUnit: 'Казначейство', position: 'Аналитик' } });
      await expectCode(catalogs.createItem(tx, x.actor, STAFF, { value: 'Без Структуры' }), 'EMPTY_ORG_UNIT');
      await expectCode(person(tx, x, 'петров пётр', 'казначейство'), 'DUPLICATE');
      const b = await person(tx, x, 'Петров Пётр', 'Розница');
      await person(tx, x, 'Антонова Анна', 'Розница');
      expect((await catalogs.listItems(tx, STAFF, { includeArchived: false })).map((i) => i.value)).toEqual(['Антонова Анна', 'Петров Пётр', 'Петров Пётр']);
      await expectCode(catalogs.updateItem(tx, x.actor, b.id, { version: b.version, orgUnit: 'Казначейство' }), 'DUPLICATE');
      await expectCode(catalogs.updateItem(tx, x.actor, b.id, { version: b.version, orgUnit: ' ' }), 'EMPTY_ORG_UNIT');
      await expectCode(catalogs.createItem(tx, x.actor, 'systems', { value: 'Система', orgUnit: 'Розница' }), 'NOT_STAFF');
      expect(await catalogs.updateItem(tx, x.actor, a.id, { version: a.version, position: null })).toMatchObject({ position: null, orgUnit: 'Казначейство' });
    }));
});

describe('поле «Сотрудник другой структуры»', () => {
  it('в записи — «ФИО, структура»; виджет; смена структуры видна в поиске; используемого не удалить, архивного не выбрать', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const p = await person(tx, x, 'Петров Пётр', 'Казначейство');
      const f = await addField(tx, x, { label: 'Заявитель', type: 'catalog', catalogCode: STAFF, analyticsRole: 'dimension' });
      expect((await lastAudit(tx)).diff).toMatchObject({ summary: expect.stringContaining('(Сотрудник другой структуры)') });
      const rec = await records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'А', [f.id]: p.id } });
      expect(rec.display[f.id]).toBe('Петров Пётр, Казначейство');
      expect((await widgetData(tx, `field:${f.id}`)).rows).toMatchObject([{ label: 'Петров Пётр, Казначейство', count: 1 }]);
      await expectCode(catalogs.deleteItem(tx, x.actor, p.id, p.version), 'IN_USE');

      const moved = await catalogs.updateItem(tx, x.actor, p.id, { version: p.version, orgUnit: 'Розничный блок' });
      const row = await tx.registerRecord.findUniqueOrThrow({ where: { id: rec.id } });
      expect(row.searchText.toLowerCase()).toContain('розничный блок');
      expect(row.version).toBe(rec.version);

      await catalogs.archiveItem(tx, x.actor, p.id, moved.version);
      expect((await records.getRecord(tx, rec.id)).display[f.id]).toBe('Петров Пётр, Розничный блок');
      await expectCode(records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'Б', [f.id]: p.id } }), 'INVALID_VALUES');
    }));

  it('Excel: выгрузка «ФИО, структура», обратный импорт — и по одному ФИО', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const p = await person(tx, x, 'Петров Пётр', 'Казначейство');
      const s = await person(tx, x, 'Сидорова Анна', 'Розница');
      const f = await addField(tx, x, { label: 'Заявитель', type: 'catalog', catalogCode: STAFF });
      const rec = await records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'А', [f.id]: p.id } });
      const { buffer } = await excel.exportRegister(tx, x.reg.id);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
      const ws = must(wb.getWorksheet('Реестр'));
      let col = 0;
      ws.getRow(1).eachCell((c, n) => { if (String(c.value) === 'Заявитель') col = n; });
      expect(ws.getRow(2).getCell(col).value).toBe('Петров Пётр, Казначейство');
      ws.getRow(2).getCell(col).value = 'Сидорова Анна';
      const preview = await excel.previewImport(tx, x.actor, x.reg.id, Buffer.from(await wb.xlsx.writeBuffer()), 'r.xlsx');
      await excel.applyImport(tx, x.actor, preview.id);
      expect((await records.getRecord(tx, rec.id)).values[f.id]).toBe(s.id);
    }));
});

describe('смена типа на сотрудника', () => {
  it('варианты для экрана: весь список типов с причиной недоступности; многострочное поле — причина целиком', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const f = await addField(tx, x, { label: 'Заявитель', type: 'text' });
      const reasons = async (id: string) => Object.fromEntries((await structure.typeOptions(tx, id)).targets.map((t) => [t.catalogCode ?? t.to, t.reason]));
      expect(await reasons(f.id)).toEqual({
        text: 'current', select: null, number: null, date: null, user: null, external_staff: null, calc: 'new_field', decision: 'new_field', catalog: null, file: 'new_field', link: 'new_field',
      });
      await records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'А', [f.id]: 'текст', [x.f.owner]: x.adminId } });
      expect(await structure.typeOptions(tx, f.id)).toMatchObject({ filled: 1, blocked: null });
      expect(await reasons(f.id)).toMatchObject({ number: null, user: null, external_staff: null, catalog: 'has_data' });
      expect(await reasons(x.f.owner)).toMatchObject({ text: null, user: 'current', external_staff: 'has_data', number: 'has_data' });
      const note = await addField(tx, x, { label: 'Примечание', type: 'text', settings: { text: { multiline: true } } });
      expect((await structure.typeOptions(tx, note.id)).blocked).toContain('Многострочный текст');
    }));

  it('текст → «Сотрудник другой структуры»: все найдены — ссылки; кого-то нет — ничего не меняется', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const p = await person(tx, x, 'Петров Пётр', 'Казначейство');
      const f = await addField(tx, x, { label: 'Заявитель', type: 'text' });
      const a = await records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'А', [f.id]: 'петров пётр' } });
      const b = await records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'Б', [f.id]: 'Неизвестный Иван' } });
      const target = { to: 'catalog' as const, catalogCode: STAFF };
      const bad = await structure.previewTypeChange(tx, f.id, target);
      expect(bad).toMatchObject({ kind: 'from_text', affected: 1, errors: [{ number: b.number, value: 'Неизвестный Иван' }] });
      expect(bad.samples).toEqual([{ number: a.number, from: 'петров пётр', to: 'Петров Пётр, Казначейство' }]);
      await expectCode(structure.applyTypeChange(tx, x.actor, f.id, { version: f.version, ...target }), 'TYPE_CHANGE_VALUES');
      expect((await records.getRecord(tx, a.id)).values[f.id]).toBe('петров пётр');

      await records.updateRecord(tx, x.actor, b.id, { version: b.version, values: { [f.id]: null } });
      const after = await structure.applyTypeChange(tx, x.actor, f.id, { version: f.version, ...target });
      expect(after.fields.find((q) => q.id === f.id)).toMatchObject({ type: 'catalog', catalogCode: STAFF });
      expect((await records.getRecord(tx, a.id)).values[f.id]).toBe(p.id);
      expect((await records.recordHistory(tx, a.id))[0]).toMatchObject({ via: 'type_change', changes: [{ from: 'петров пётр', to: 'Петров Пётр, Казначейство' }] });

      // Обратно в текст — подпись; в «Сотрудника ИБ» с данными напрямую нельзя.
      await expectCode(structure.previewTypeChange(tx, f.id, { to: 'user' }), 'TYPE_CHANGE_FORBIDDEN');
      const text = await structure.applyTypeChange(tx, x.actor, f.id, { version: await version(x, f.id), to: 'text' });
      expect(text.fields.find((q) => q.id === f.id)).toMatchObject({ type: 'text', catalogCode: null });
      expect((await records.getRecord(tx, a.id)).values[f.id]).toBe('Петров Пётр, Казначейство');
    }));

  it('текст → «Сотрудник ИБ»: по ФИО активного сотрудника ИБ; неоднозначное и отключённый — ошибка', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const u = await makeUser(tx, ['ib_staff'], { fullName: 'Уникальная Тестова' });
      await makeUser(tx, ['ib_staff'], { fullName: 'Двойников Иван' });
      await makeUser(tx, ['ib_staff'], { fullName: 'Двойников Иван' });
      const f = await addField(tx, x, { label: 'Кто', type: 'text' });
      const a = await records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'А', [f.id]: 'Уникальная Тестова' } });
      const b = await records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'Б', [f.id]: 'Двойников Иван' } });
      expect((await structure.previewTypeChange(tx, f.id, { to: 'user' })).errors.map((e) => e.number)).toEqual([b.number]);
      await records.updateRecord(tx, x.actor, b.id, { version: b.version, values: { [f.id]: null } });
      await structure.applyTypeChange(tx, x.actor, f.id, { version: f.version, to: 'user' });
      expect((await records.getRecord(tx, a.id)).values[f.id]).toBe(u.id);
      expect((await records.recordHistory(tx, a.id))[0]).toMatchObject({ changes: [{ to: 'Уникальная Тестова' }] });
    }));

  it('заполненный «Сотрудник ИБ» остаётся как был; пустое поле меняется в обе стороны', () =>
    inTx(async (tx) => {
      const x = await makeRegister(tx);
      const f = await addField(tx, x, { label: 'Кто', type: 'user' });
      const to = await structure.applyTypeChange(tx, x.actor, f.id, { version: f.version, to: 'catalog', catalogCode: STAFF });
      expect(to.fields.find((q) => q.id === f.id)).toMatchObject({ type: 'catalog', catalogCode: STAFF });
      await structure.applyTypeChange(tx, x.actor, f.id, { version: await version(x, f.id), to: 'user' });
      const rec = await records.createRecord(tx, x.actor, x.reg.id, { values: { [x.f.title]: 'А', [f.id]: x.adminId } });
      await expectCode(structure.previewTypeChange(tx, f.id, { to: 'catalog', catalogCode: STAFF }), 'TYPE_CHANGE_FORBIDDEN');
      await expectCode(structure.previewTypeChange(tx, f.id, { to: 'text', catalogCode: STAFF }), 'NO_CATALOG');
      expect((await records.getRecord(tx, rec.id)).values[f.id]).toBe(x.adminId);
    }));
});
