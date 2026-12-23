import { describe, expect, it } from 'vitest';
import { homePath, safeReturnPath, visibleNav } from './nav';

describe('меню по правам', () => {
  it('с ib.work видны все разделы', () => {
    expect(visibleNav(['ib.work']).map((i) => i.title)).toEqual([
      'Мой день', 'Задачи', 'Уязвимости', 'Активы', 'Инциденты', 'Реестр рисков', 'Конструктор реестров', 'Документы', 'Доказательства', 'Осведомлённость', 'Дежурство SOC', 'Дашборд', 'Мониторинг', 'Настройки',
    ]);
    expect(homePath(['ib.work'])).toBe('/today');
  });

  it('без ib.work виден только раздел «Документы»', () => {
    expect(visibleNav([]).map((i) => i.title)).toEqual(['Документы']);
    expect(homePath([])).toBe('/documents');
  });

  it('«Журнал» — только с правом «Журнал действий», ib.work для него не нужен (релиз 1.2.0)', () => {
    expect(visibleNav(['ib.work']).map((i) => i.title)).not.toContain('Журнал');
    expect(visibleNav(['ib.work', 'audit.view']).map((i) => i.title)).toContain('Журнал');
    expect(visibleNav(['audit.view', 'docs.approve.head']).map((i) => i.title)).toEqual(['Документы', 'Журнал']);
    expect(visibleNav(['monitor.kiosk', 'audit.view']).map((i) => i.title)).toEqual(['Мониторинг']);
  });

  it('«Самооценка» — только с правом «Самооценка», в группе «Контроль», ib.work не нужен (этап Д)', () => {
    expect(visibleNav(['ib.work', 'audit.view', 'users.manage']).map((i) => i.title)).not.toContain('Самооценка');
    expect(visibleNav(['assessment.manage']).map((i) => i.title)).toEqual(['Документы', 'Самооценка']);
    expect(visibleNav(['ib.work', 'assessment.manage']).filter((i) => i.group === 'control').map((i) => i.title)).toEqual(['Документы', 'Доказательства', 'Самооценка', 'Осведомлённость', 'Дежурство SOC']);
    expect(visibleNav(['monitor.kiosk', 'assessment.manage']).map((i) => i.title)).toEqual(['Мониторинг']);
  });

  it('«Отчёты» — один из кодов reports.* или «Задачи: отчёт», всегда вместе с ib.work (1.18.0)', () => {
    const has = (p: string[]) => visibleNav(p).some((i) => i.title === 'Отчёты');
    for (const p of ['reports.view', 'reports.soc', 'reports.manage', 'tasks.report']) {
      expect(has(['ib.work', p]), p).toBe(true);
      expect(has([p]), p).toBe(false);
    }
    expect(has(['ib.work'])).toBe(false);
  });

  it('настенный монитор видит только «Мониторинг»', () => {
    expect(visibleNav(['monitor.kiosk']).map((i) => i.title)).toEqual(['Мониторинг']);
    expect(homePath(['monitor.kiosk'])).toBe('/monitor');
  });
});

describe('возврат после входа', () => {
  it('только внутренний путь портала', () => {
    expect(safeReturnPath('/registers')).toBe('/registers');
    expect(safeReturnPath('/evidence?ev=1')).toBe('/evidence?ev=1');
    for (const bad of [undefined, null, 42, '', 'registers', '/login', '//evil.example', '/\\evil.example', '/x\\y', 'https://evil.example', '/\u0000x']) {
      expect(safeReturnPath(bad), String(bad)).toBeNull();
    }
  });
});

describe('служебная учётная запись (1.8.0, ADR-0036)', () => {
  it('видит только «Настройки», стартовая — /settings', () => {
    const perms = ['settings.manage', 'users.manage'];
    expect(visibleNav(perms, true).map((i) => i.title)).toEqual(['Настройки']);
    expect(homePath(perms, true)).toBe('/settings');
  });
  it('«Настройки» видны и без ib.work — тем, кто ведёт настройки или пользователей; «Документы» — всем, кроме служебной', () => {
    expect(visibleNav(['settings.manage']).map((i) => i.title)).toEqual(['Документы', 'Настройки']);
    expect(visibleNav(['users.manage']).map((i) => i.title)).toContain('Настройки');
    expect(visibleNav([]).map((i) => i.title)).toEqual(['Документы']);
  });
});

describe('группы меню (1.16.0)', () => {
  it('Работа, Реестры, Контроль, Обзор; внизу — Журнал и Настройки', () => {
    const groups = visibleNav(['ib.work', 'audit.view', 'assessment.manage']).map((i) => `${i.group}:${i.title}`);
    expect(groups).toEqual([
      'work:Мой день', 'work:Задачи', 'registers:Уязвимости', 'registers:Активы', 'registers:Инциденты', 'registers:Реестр рисков', 'registers:Конструктор реестров',
      'control:Документы', 'control:Доказательства', 'control:Самооценка', 'control:Осведомлённость', 'control:Дежурство SOC',
      'overview:Дашборд', 'overview:Мониторинг', 'foot:Журнал', 'foot:Настройки',
    ]);
  });
});
