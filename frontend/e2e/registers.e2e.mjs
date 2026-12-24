// Сквозной тест конструктора реестров тем же путём, что и браузер пользователя:
// Chrome → Vite (прокси /api) → backend → PostgreSQL, cookie сессии и Origin,
// настоящие щелчки мыши и ввод с клавиатуры. Каждая операция изменения проверяется по телу запроса,
// ответу и результату на экране.
//
//   npm run test:e2e   (логин и пароль — из frontend/.env.e2e или E2E_LOGIN / E2E_PASSWORD)
//
// Каждый тест готовит свои данные сам (реестры «Реестр E2E-… <назначение>» через API) и начинает
// с полной загрузки страницы, поэтому падение одного теста не валит остальные.
// В конце все реестры прогона уходят в архив (данные реестров не удаляются).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { $, launchBrowser, sleep } from './browser.mjs';

// exceljs — из backend: тесту нужно собрать файл импорта, во frontend зависимость не добавляется.
const ExcelJS = createRequire(new URL('../../backend/package.json', import.meta.url))('exceljs');

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const LOGIN = process.env.E2E_LOGIN;
const PASSWORD = process.env.E2E_PASSWORD;
const RUN = Date.now().toString(36);
const REG = `Реестр E2E-${RUN}`;

let ui;
let tmp;
let me;
/** Реестр, на котором работают тесты вкладок, полей и карточки. Создаётся через API в before(). */
let base;
/** Все реестры прогона: в конце уходят в архив. */
const created = [];
let navSeq = 0;

const fieldRow = (label) => `[...document.querySelectorAll('table.fields-tbl tbody tr')].find((tr) => tr.querySelector('b')?.textContent === ${JSON.stringify(label)})`;
const recRow = (text) => `[...document.querySelectorAll('table.recs tbody tr')].find((tr) => tr.textContent.includes(${JSON.stringify(text)}))`;
const drawer = `document.querySelector('aside.drawer')`;
const cardInput = (label) => `[...document.querySelectorAll('.recform > label')].find((l) => l.firstChild?.textContent === ${JSON.stringify(label)})?.querySelector('input, select, textarea')`;
const addForm = `document.querySelector('form.add-field')`;
const fieldDrawer = `document.querySelector('aside.drawer[aria-label="Настройки поля"]')`;
const tab = (name) => `[...document.querySelectorAll('.reg-bar [role=tab]')].find((b) => b.textContent === ${JSON.stringify(name)})`;
const pickerTitle = `document.querySelector('.reg-bar .reg-title')?.textContent`;
const dlgOf = (title) => `document.querySelector('[role=dialog][aria-label="${title}"], [role=alertdialog][aria-label="${title}"]')`;
const tabsRect = `(() => { const r = document.querySelector('.reg-bar [role=tablist]').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width)].join(','); })()`;
const TAB_CONTENT = { fields: `!!document.querySelector('table.fields-tbl')`, records: `!!document.querySelector('table.recs')`, automation: `!!document.querySelector('form[aria-label="Новое правило"]')` };

/** Запрос к API из страницы (cookie сессии и Origin — как у пользователя); подготовка данных теста. */
async function api(method, path, body) {
  const res = await ui.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify(body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })})
    .then(async (r) => ({ status: r.status, text: await r.text() }))`);
  assert.ok(res.status >= 200 && res.status < 300, `${method} ${path} → ${res.status} ${res.text}`);
  return res.text ? JSON.parse(res.text) : null;
}

const fieldOf = (reg, label) => {
  const f = reg.fields.find((x) => x.label === label);
  assert.ok(f, `в реестре «${reg.name}» нет поля «${label}»`);
  return f;
};
const optionOf = (reg, label, option) => fieldOf(reg, label).options.find((o) => o.label === option).id;

/**
 * Реестр для теста через API. fields — тела POST /fields; calcRule может быть функцией от реестра
 * (ей нужны id полей, созданных раньше).
 */
async function makeRegister(suffix, fields = []) {
  let reg = await api('POST', '/api/v1/registers', { name: `${REG} ${suffix}` });
  created.push(reg.id);
  for (const f of fields) {
    reg = await api('POST', `/api/v1/registers/${reg.id}/fields`, typeof f.calcRule === 'function' ? { ...f, calcRule: f.calcRule(reg) } : f);
  }
  return reg;
}

/** Запись через API; values — по названиям полей, списки — по названию значения, «me» — текущий пользователь. */
async function makeRecord(reg, values) {
  const out = {};
  for (const [label, v] of Object.entries(values)) {
    const f = fieldOf(reg, label);
    out[f.id] = f.type === 'select' ? optionOf(reg, label, v) : f.type === 'user' && v === 'me' ? me.id : v;
  }
  return api('POST', `/api/v1/registers/${reg.id}/records`, { values: out });
}

/** Каждый тест начинает с полной загрузки страницы: без открытых панелей, окон и чужого состояния. */
async function openReg(reg, tabName) {
  await ui.goto(`/registers?run=${++navSeq}#${reg.id}/${tabName}`);
  await ui.waitFor(`location.hash === ${JSON.stringify(`#${reg.id}/${tabName}`)} && ${pickerTitle} === ${JSON.stringify(reg.name)} && ${TAB_CONTENT[tabName]}`,
    `реестр «${reg.name}», вкладка ${tabName}`);
  // Замеры положения — после загрузки шрифтов: подмена шрифта меняет ширину вкладок.
  await ui.evaluate('document.fonts.ready.then(() => true)');
}

const BASE_FIELDS = [
  { label: 'Уровень', type: 'select', options: ['Высокий', 'Средний'], analyticsRole: 'dimension' },
  { label: 'Баллы', type: 'number' },
  { label: 'Выявлено', type: 'date' },
  { label: 'Новый срок', type: 'date' },
  { label: 'Ответственный', type: 'user' },
  { label: 'Комментарий', type: 'text' },
  { label: 'Примечание', type: 'text' },
  { label: 'Решение ОУР', type: 'decision', options: ['Ожидает решения', 'Принят', 'Отклонён'] },
  {
    label: 'Срок устранения', type: 'calc',
    calcRule: (reg) => ({
      fromFieldId: fieldOf(reg, 'Выявлено').id, byFieldId: fieldOf(reg, 'Уровень').id, overrideFieldId: fieldOf(reg, 'Новый срок').id,
      days: { [optionOf(reg, 'Уровень', 'Высокий')]: 14, [optionOf(reg, 'Уровень', 'Средний')]: 30 },
    }),
  },
];

async function act(label, within, method, urlPart, status = 200) {
  const m = ui.mark();
  await ui.click($.button(label, within), `«${label}»`);
  const req = await ui.request(m, method, urlPart);
  assert.equal(req.status, status, `${label}: ${method} ${urlPart} → ${req.status} ${req.body ?? ''}`);
  return req;
}

const setNative = (expr, value) => ui.evaluate(`(() => { const el = ${expr};
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true })); })()`);

/** Открыть панель «Настройки поля» щелчком по строке; сам щелчок ничего не отправляет. */
async function openField(label) {
  const m0 = ui.mark();
  await ui.click(fieldRow(label), `строка поля «${label}»`);
  await ui.waitFor(`${fieldDrawer}?.querySelector('.dr-title')?.textContent === ${JSON.stringify(label)}`, `панель поля «${label}»`);
  await sleep(250);
  assert.deepEqual(ui.requestsSince(m0).filter((r) => r.method !== 'GET'), [], 'щелчок по строке поля не должен отправлять запросы');
  await assertDrawerPlacement(fieldDrawer);
}

/** Боковая панель у правого края окна, затемнение — на всё окно (а не внутри стеклянной колонки). */
async function assertDrawerPlacement(drawerExpr) {
  const g = await ui.evaluate(`(() => { const d = ${drawerExpr}.getBoundingClientRect(); const b = document.querySelector('.drawer-backdrop').getBoundingClientRect();
    // Затемнение — fixed inset:0, то есть всё окно без места под полосу прокрутки; панель — у его правого края.
    return { right: Math.round(b.right - d.right), bw: Math.round(b.width), bh: Math.round(b.height), w: Math.round(document.body.clientWidth), h: innerHeight }; })()`);
  assert.ok(g.right >= 0 && g.right <= 24, `панель у правого края окна (отступ ${g.right}px)`);
  assert.deepEqual([g.bw, g.bh], [g.w, g.h], 'затемнение на всё окно');
}

async function closeField() {
  await ui.click($.button('Закрыть', fieldDrawer));
  await ui.waitFor(`!${fieldDrawer}`, 'панель поля закрыта');
}

async function addField(label, type, { options, role } = {}) {
  await ui.type($.field('Название поля', addForm), label);
  await ui.select($.field('Тип', addForm), type);
  if (options) await ui.type($.field('Значения списка', addForm), options);
  if (role) await ui.select($.field('Для аналитики', addForm), role);
}

async function submitField(label) {
  const m = ui.mark();
  await ui.click($.button('Добавить поле'));
  const req = await ui.request(m, 'POST', '/fields');
  assert.equal(req.status, 200, `поле «${label}»: ${req.status}`);
  await ui.waitFor(`!!${fieldRow(label)}`, `поле «${label}» в таблице`);
  return req;
}

before(async () => {
  assert.ok(LOGIN && PASSWORD, 'Задайте E2E_LOGIN и E2E_PASSWORD (пользователь с ролью «Супер-администратор»)');
  tmp = mkdtempSync(join(tmpdir(), 'ibportal-e2e-xlsx-'));
  ui = await launchBrowser({ baseUrl: BASE });
  await ui.goto('/login');
  await ui.type(`document.querySelector('input[name=username]')`, LOGIN);
  await ui.type(`document.querySelector('input[name=password]')`, PASSWORD);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, 'вход');
  me = (await api('GET', '/api/v1/auth/me')).user;
  base = await makeRegister('основной', BASE_FIELDS);
});

after(async () => {
  // Уборка: всё, что создал прогон, — в архив, даже если тест упал на середине.
  for (const id of ui ? created : []) {
    await ui.evaluate(`fetch('/api/v1/registers/${id}').then((r) => r.json()).then((reg) => reg.archived ? null
      : fetch('/api/v1/registers/${id}/archive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: reg.version }) }))`).catch(() => undefined);
  }
  if (ui) {
    assert.deepEqual(ui.consoleErrors, [], 'ошибки JavaScript в странице');
    ui.close();
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('Реестр', () => {
  it('шапка: создать реестр кнопкой «+», переименовать через меню; адрес #реестр/вкладка', async () => {
    await ui.goto('/registers');
    await ui.waitFor(`document.querySelector('h1')?.textContent === 'Другие реестры' && !!document.querySelector('.v-tree')`, 'раздел с деревом');
    await ui.click(`document.querySelector('.v-tree button[aria-label="Создать реестр"]')`);
    await ui.type(`document.querySelector('input[aria-label="Название нового реестра"]')`, `${REG} черновик`);
    const m = ui.mark();
    await ui.click($.button('Создать', dlgOf('Создать реестр')));
    const req = await ui.request(m, 'POST', '/api/v1/registers');
    assert.equal(req.status, 201);
    await ui.waitFor(`${pickerTitle} === ${JSON.stringify(`${REG} черновик`)} && location.hash.endsWith('/fields')`, 'новый реестр открыт на «Полях»');
    const id = await ui.evaluate(`location.hash.slice(1).split('/')[0]`);
    created.push(id);

    await ui.click(`document.querySelector('button[aria-label="Действия реестра"]')`);
    await ui.click(`[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent === 'Переименовать')`);
    await ui.type(`document.querySelector('input[aria-label="Название реестра"]')`, `${REG} шапка`);
    const m2 = ui.mark();
    await ui.click($.button('Сохранить', `document.querySelector('[role=dialog]')`));
    const rn = await ui.request(m2, 'PATCH', `/registers/${id}`);
    assert.equal(rn.status, 200);
    assert.equal(rn.json.name, `${REG} шапка`);
    await ui.waitFor(`${pickerTitle} === ${JSON.stringify(`${REG} шапка`)}`, 'новое имя в шапке');
  });

  it('переключатель вкладок не сдвигается; «Автоматизация» открывается; выбор сохраняется после обновления', async () => {
    await openReg(base, 'fields');
    const onFields = await ui.evaluate(tabsRect);
    await ui.click(tab('Записи'));
    await ui.waitFor(`location.hash === ${JSON.stringify(`#${base.id}/records`)} && ${TAB_CONTENT.records}`, 'вкладка «Записи»');
    assert.equal(await ui.evaluate(tabsRect), onFields, 'переключатель на том же месте');
    // Этап 4: вкладка «Автоматизация» рабочая.
    await ui.click(tab('Автоматизация'));
    await ui.waitFor(`location.hash === ${JSON.stringify(`#${base.id}/automation`)} && ${TAB_CONTENT.automation}`, 'вкладка «Автоматизация»');
    assert.equal(await ui.evaluate(`${tab('Автоматизация')}.getAttribute('aria-disabled')`), null, '«Автоматизация» активна');
    assert.equal(await ui.evaluate(tabsRect), onFields, 'переключатель на том же месте');
    await ui.click(tab('Поля'));
    await ui.waitFor(`location.hash === ${JSON.stringify(`#${base.id}/fields`)}`, 'вкладка «Поля»');
    await ui.reload('обновление страницы');
    await ui.waitFor(`${pickerTitle} === ${JSON.stringify(base.name)} && ${TAB_CONTENT.fields}`, 'после обновления — тот же реестр и вкладка');
    await ui.evaluate('document.fonts.ready.then(() => true)');
    assert.equal(await ui.evaluate(tabsRect), onFields, 'после обновления переключатель на том же месте');
  });

  it('папки: создать, вложить, реестр в папке через «+», переместить, найти, удалить папку — реестры остаются', async () => {
    const F = `Папка ${RUN}`;
    const tree = `document.querySelector('.v-tree')`;
    const fold = (name) => `document.querySelector('[data-folder=${JSON.stringify(name)}]')`;
    const inTree = (name, within = tree) => `[...(${within}?.querySelectorAll('button.tn') ?? [])].find((b) => b.querySelector('.t')?.firstChild?.textContent === ${JSON.stringify(name)})`;
    const answer = async (mark, method, url) => ui.response(await ui.request(mark, method, url));
    const menuOf = async (name, what) => {
      await ui.click(`document.querySelector('button[aria-label="Действия папки «${name}»"]')`, `меню папки «${name}»`);
      await ui.click(`[...document.querySelectorAll('.float-menu [role=menuitem]')].find((b) => b.textContent === ${JSON.stringify(what)})`, what);
    };
    await ui.goto(`/registers?run=${++navSeq}`);
    await ui.waitFor(`!!${tree}`, 'дерево');
    let m = ui.mark();
    await ui.click($.button('+ Папка', tree));
    await ui.type(`document.querySelector('input[aria-label="Название папки"]')`, F);
    await ui.click($.button('Создать', dlgOf('Создать папку')));
    const f = await answer(m, 'POST', '/register-folders');
    await ui.waitFor(`location.search === '?folder=${f.id}' && document.querySelector('h1')?.textContent === ${JSON.stringify(F)}`, 'новая папка открыта');

    m = ui.mark();
    await menuOf(F, 'Создать папку внутри');
    await ui.type(`document.querySelector('input[aria-label="Название папки"]')`, 'Правила');
    await ui.click($.button('Создать', dlgOf('Создать папку')));
    const inner = await answer(m, 'POST', '/register-folders');
    assert.equal(inner.parentId, f.id);
    await ui.waitFor(`document.querySelector('h1')?.textContent === 'Правила' && !!${inTree('Правила', fold(F))}`, 'вложенная папка в дереве');

    // «+» в открытой папке предлагает её.
    m = ui.mark();
    await ui.click(`document.querySelector('.v-tree button[aria-label="Создать реестр"]')`);
    await ui.type(`document.querySelector('input[aria-label="Название нового реестра"]')`, `${REG} в папке`);
    await ui.click($.button('Создать', dlgOf('Создать реестр')));
    const reg = await answer(m, 'POST', '/api/v1/registers');
    created.push(reg.id);
    assert.equal(reg.folderId, inner.id);
    await ui.waitFor(`document.querySelector('.reg-bar .v-crumbs')?.textContent.includes('Правила') && ${inTree(`${REG} в папке`, fold('Правила'))}?.getAttribute('aria-current') === 'true'`, 'реестр открыт, путь и дерево');

    // Реестр без папки перемещается через меню.
    await openReg(base, 'records');
    await ui.click(`document.querySelector('button[aria-label="Действия реестра"]')`);
    await ui.click(`[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent === 'Переместить в папку…')`);
    await ui.select(`document.querySelector('[role=dialog] select[aria-label="Папка реестра"]')`, f.id);
    m = ui.mark();
    await ui.click($.button('Переместить', `document.querySelector('[role=dialog]')`));
    assert.equal((await answer(m, 'PATCH', `/registers/${base.id}`)).folderId, f.id);
    await ui.waitFor(`!!${inTree(base.name, fold(F))}`, 'реестр в папке');

    await ui.type(`document.querySelector('input[aria-label="Найти реестр"]')`, `${REG} в пап`);
    await ui.waitFor(`document.querySelectorAll('.v-tree button.tn').length === 1 && ${tree}.textContent.includes(${JSON.stringify(`${F} / Правила`)})`, 'поиск с путём');
    await ui.goto(`/registers?folder=${f.id}&run=${++navSeq}`);
    await ui.waitFor(`document.querySelectorAll('.reg-sec .v-tcard').length === 2`, 'карточки папки и вложенной');

    m = ui.mark();
    await menuOf(F, 'Удалить папку…');
    await ui.click($.button('Удалить папку', `document.querySelector('[role=alertdialog]')`));
    assert.deepEqual(await answer(m, 'POST', `/register-folders/${f.id}/delete`), { registers: 1, folders: 1 });
    await ui.waitFor(`!${fold(F)} && !!${inTree(base.name)} && !!${fold('Правила')}`, 'содержимое уровнем выше');
    assert.equal((await api('GET', `/api/v1/registers/${base.id}`)).folderId, null);
    await api('POST', `/api/v1/register-folders/${inner.id}/delete`, { version: inner.version + 1 });
  });
});

describe('Поля', () => {
  it('добавить поля всех типов, включая вычисляемое и решение', async () => {
    await openReg(await makeRegister('поля'), 'fields');
    await addField('Уровень', 'select', { options: 'Высокий, Средний', role: 'dimension' });
    await submitField('Уровень');
    await addField('Баллы', 'number');
    await submitField('Баллы');
    for (const label of ['Выявлено', 'Новый срок']) {
      await addField(label, 'date');
      await submitField(label);
    }
    await addField('Ответственный', 'user');
    await submitField('Ответственный');
    await addField('Комментарий', 'text');
    await submitField('Комментарий');
    await addField('Решение ОУР', 'decision', { options: 'Ожидает решения, Принят, Отклонён' });
    await submitField('Решение ОУР');

    await addField('Срок устранения', 'calc');
    const pick = (aria, label) => ui.evaluate(`[...document.querySelector('.calc-editor select[aria-label="${aria}"]').options].find((o) => o.textContent === ${JSON.stringify(label)}).value`);
    await ui.select(`document.querySelector('.calc-editor select[aria-label="Поле-дата"]')`, await pick('Поле-дата', 'Выявлено'));
    await ui.select(`document.querySelector('.calc-editor select[aria-label="Поле-список"]')`, await pick('Поле-список', 'Уровень'));
    await ui.select(`document.querySelector('.calc-editor select[aria-label="Переопределение"]')`, await pick('Переопределение', 'Новый срок'));
    await ui.type(`document.querySelector('input[aria-label="Дней: Высокий"]')`, '14');
    await ui.type(`document.querySelector('input[aria-label="Дней: Средний"]')`, '30');
    const req = await submitField('Срок устранения');
    const rule = req.json.calcRule;
    assert.equal(Object.values(rule.days).sort((a, b) => a - b).join(), '14,30');
    assert.ok(rule.overrideFieldId);
    assert.match(await ui.text(fieldRow('Срок устранения')), /«Выявлено» \+ срок по «Уровень»/);
  });

  it('следующее поле, начатое до конца обновления, не стирается', async () => {
    // Медленный сервер: поле уже в таблице, а перезапрос списка реестров ещё идёт.
    // Начатое в это время название и тип следующего поля сброс формы не трогает.
    await openReg(await makeRegister('ввод'), 'fields');
    await addField('Первое', 'select', { options: 'А, Б' });
    ui.holdResponses(/\/api\/v1\/registers$/);
    try {
      const m = ui.mark();
      await ui.click($.button('Добавить поле'));
      assert.equal((await ui.request(m, 'POST', '/fields')).status, 200);
      await ui.waitFor(`!!${fieldRow('Первое')}`, 'поле «Первое» в таблице');
      await ui.type($.field('Название поля', addForm), 'Второе');
      await ui.select($.field('Тип', addForm), 'number');
    } finally {
      ui.releaseResponses();
    }
    await ui.waitFor(`document.body.textContent.includes('Поле «Первое» добавлено')`, 'уведомление о первом поле');
    assert.equal(await ui.evaluate(`${$.field('Название поля', addForm)}.value`), 'Второе', 'название следующего поля на месте');
    assert.equal(await ui.evaluate(`${$.field('Тип', addForm)}.value`), 'number', 'тип следующего поля на месте');
    await submitField('Второе');
  });

  it('строка поля — одна линия, «Для аналитики» в каждой строке', async () => {
    await openReg(base, 'fields');
    const rows = await ui.evaluate(`[...document.querySelectorAll('table.fields-tbl tbody tr')].map((tr) => ({
      label: tr.querySelector('b')?.textContent, select: !!tr.querySelector('[role=combobox].role-select'),
      disabled: tr.querySelector('[role=combobox].role-select')?.disabled, buttons: tr.querySelectorAll('button:not([role=combobox])').length,
    }))`);
    assert.ok(rows.length >= BASE_FIELDS.length, `строки полей: ${rows.length}`);
    assert.ok(rows.every((r) => r.select), 'список «Для аналитики» есть в каждой строке');
    // С 1.8.0 текст может быть «измерением» (решение владельца 9): выбор роли у него активен.
    assert.equal(rows.find((r) => r.label === 'Комментарий')?.disabled, false, 'для текста — выбор «Измерение» доступен');
    assert.ok(rows.every((r) => r.buttons <= 2), 'в строке только стрелки порядка');
  });

  it('панель поля: переименование; стрелки порядка и роль аналитики в строке', async () => {
    await openReg(base, 'fields');
    await openField('Примечание');
    await ui.type(`${fieldDrawer}.querySelector('input[aria-label="Название поля"]')`, 'Примечание ДИКТ');
    const m1 = ui.mark();
    await ui.click($.button('Сохранить', fieldDrawer));
    assert.equal((await ui.request(m1, 'PATCH', '/register-fields/')).json.label, 'Примечание ДИКТ');
    await ui.waitFor(`!!${fieldRow('Примечание ДИКТ')}`, 'поле переименовано');
    await closeField();

    const m2 = ui.mark();
    await ui.click(`document.querySelector('button[aria-label="Поле «Примечание ДИКТ» выше"]')`);
    assert.equal((await ui.request(m2, 'POST', '/move')).status, 200);
    assert.equal(await ui.evaluate(`!!${fieldDrawer}`), false, 'стрелка не открывает панель');
    const m3 = ui.mark();
    await ui.select(`${fieldRow('Баллы')}.querySelector('select')`, 'metric');
    assert.equal((await ui.request(m3, 'PATCH', '/register-fields/')).json.analyticsRole, 'metric');
    await ui.waitFor(`[...document.querySelectorAll('.prev-card .ttl span')].some((s) => s.textContent === 'Баллы')`, 'виджет «Баллы» в «Попадёт на дашборд»');
  });

  it('значения списка в панели: добавить, переименовать, архив, удалить; закрытый статус', async () => {
    await openReg(base, 'fields');
    await openField('Уровень');
    const editor = `${fieldDrawer}.querySelector('.options-editor')`;
    await ui.type(`${editor}.querySelector('input[aria-label="Новое значение поля «Уровень»"]')`, 'Низкий');
    await act('Добавить значение', editor, 'POST', '/options');
    const optRow = (l) => `[...${editor}.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('b')?.textContent === ${JSON.stringify(l)})`;
    await ui.waitFor(`!!${optRow('Низкий')}`, 'новое значение');
    await ui.click($.button('Изменить', optRow('Низкий')));
    await ui.type(`${editor}.querySelector('input[aria-label="Значение списка"]')`, 'Низкая');
    const m = ui.mark();
    await ui.click($.button('Сохранить', `${editor}.querySelector('tr.editing')`));
    assert.equal((await ui.request(m, 'PATCH', '/register-field-options/')).status, 200);
    await ui.waitFor(`!!${optRow('Низкая')}`, 'переименовано');
    await act('В архив', optRow('Низкая'), 'POST', '/archive');
    await act('Вернуть', optRow('Низкая'), 'POST', '/restore');
    // Строка — в итоговом состоянии (снова «В архив»): иначе «Удалить» уйдёт с версией до возврата и получит 409.
    await ui.waitFor(`!!${$.button('В архив', optRow('Низкая'))}`, 'значение возвращено из архива');
    await act('Удалить', optRow('Низкая'), 'POST', '/delete');
    await ui.waitFor(`!${optRow('Низкая')}`, 'значение удалено');
    await closeField();

    await openField('Статус');
    const box = `document.querySelector('input[aria-label="«В работе» закрывает запись"]')`;
    const m2 = ui.mark();
    await ui.click(box);
    assert.equal((await ui.request(m2, 'PATCH', '/register-field-options/')).json.isClosed, true);
    await ui.waitFor(`${box}?.checked === true`, 'отмечено');
    const m3 = ui.mark();
    await ui.click(box);
    assert.equal((await ui.request(m3, 'PATCH', '/register-field-options/')).json.isClosed, false);
    await closeField();
  });
});

describe('Записи', () => {
  it('карточка: создать, вычисляемый срок, правка только изменённого, история', async () => {
    await openReg(base, 'records');
    await ui.click($.button('Новая запись'));
    await ui.waitFor(`!!${drawer}?.querySelector('form.recform')`, 'карточка новой записи');
    await assertDrawerPlacement(drawer);
    await ui.type(cardInput('Наименование'), 'CVE-2026-0001');
    await ui.select(cardInput('Уровень'), await ui.evaluate(`[...${cardInput('Уровень')}.options].find((o) => o.textContent === 'Высокий').value`));
    await ui.type(cardInput('Баллы'), '7,5');
    await setNative(cardInput('Выявлено'), '2026-10-01');
    await ui.select(cardInput('Ответственный'), me.id);
    let m = ui.mark();
    await ui.click($.button('Создать запись', drawer));
    const rec = await ui.request(m, 'POST', `/registers/${base.id}/records`);
    assert.equal(rec.status, 201);
    assert.equal(Object.values(rec.json.values).includes(7.5), true);
    await ui.waitFor(`${drawer}?.textContent.includes('15.10.2026')`, 'вычисляемый срок 01.10 + 14 дней');

    await ui.type(cardInput('Баллы'), '8');
    m = ui.mark();
    await ui.click($.button('Сохранить', drawer));
    const upd = await ui.request(m, 'PATCH', '/register-records/');
    assert.equal(upd.status, 200);
    assert.deepEqual(Object.values(upd.json.values), [8], 'уходит только изменённое поле');
    assert.equal(typeof upd.json.version, 'number');
    await ui.waitFor(`${drawer}?.querySelector('.hist')?.textContent.includes('«Баллы»: 7,5 → 8')`, 'история изменений');
    await ui.click($.button('Закрыть', drawer));
    await ui.waitFor(`!${drawer} && !!${recRow('CVE-2026-0001')}`, 'запись в таблице');
  });

  it('поиск, сортировка, закрепление столбцов', async () => {
    const reg = await makeRegister('поиск', [{ label: 'Баллы', type: 'number' }]);
    await makeRecord(reg, { Наименование: 'Первый инцидент', Баллы: 1 });
    await makeRecord(reg, { Наименование: 'Второй инцидент', Баллы: 2 });
    await openReg(reg, 'records');
    let m = ui.mark();
    await ui.type(`document.querySelector('input[aria-label="Поиск по реестру"]')`, 'втор');
    await ui.request(m, 'GET', 'q=%D0%B2%D1%82%D0%BE%D1%80');
    await ui.waitFor(`document.querySelectorAll('table.recs tbody tr.rec-row').length === 1 && !!${recRow('Второй инцидент')}`, 'найдена одна запись');
    await ui.type(`document.querySelector('input[aria-label="Поиск по реестру"]')`, '');
    await ui.waitFor(`document.querySelectorAll('table.recs tbody tr.rec-row').length === 2`, 'обе записи');

    m = ui.mark();
    await ui.click(`[...document.querySelectorAll('table.recs th button')].find((b) => b.textContent.startsWith('Баллы'))`);
    assert.match((await ui.request(m, 'GET', 'sort=')).url, /dir=desc/);
    await ui.waitFor(`document.querySelector('table.recs tbody tr.rec-row')?.textContent.includes('Второй инцидент')`, 'больше баллов — выше');

    await ui.click(`document.querySelector('button[aria-label="Столбцы таблицы"]')`);
    await ui.select(`document.querySelector('#rec-pin')`, '2');
    await ui.click($.button('Готово'));
    // Столбец с галочками закреплён всегда (слева, 0px); закреплённые столбцы данных — правее него.
    await ui.waitFor(`document.querySelectorAll('table.recs thead th.pin:not(.pick-col)').length === 2`, 'закреплены 2 столбца');
    assert.equal(await ui.evaluate(`document.querySelector('table.recs thead th.pick-col').style.left`), '0px');
    const pickW = await ui.evaluate(`Math.round(document.querySelector('table.recs thead th.pick-col').getBoundingClientRect().width)`);
    const lefts = await ui.evaluate(`[...document.querySelectorAll('table.recs thead th.pin:not(.pick-col)')].map((th) => Math.round(parseFloat(th.style.left)))`);
    assert.equal(lefts[0], pickW, 'первый закреплённый — сразу за галочками');
    assert.ok(lefts[1] > lefts[0]);
  });

  it('ячейка правится на месте: Enter, Tab, Esc, ошибка и чужая правка (409) — у самой ячейки (1.18.1)', async () => {
    const reg = await makeRegister('ячейки', [{ label: 'Баллы', type: 'number' }, { label: 'Канал', type: 'text' }]);
    const rec = await makeRecord(reg, { Наименование: 'Правка на месте', Баллы: 1, Канал: 'почта' });
    await openReg(reg, 'records');
    const cell = (label) => `(() => { const i = [...document.querySelectorAll('table.recs thead th')].findIndex((th) => th.textContent.trim().startsWith(${JSON.stringify(label)})); return ${recRow('Правка на месте')}?.children[i]; })()`;
    const edit = `document.querySelector('[data-testid=cell-edit]')`;
    const input = `${edit}?.querySelector('input')`;
    await ui.waitFor(`!!${cell('Баллы')}`, 'строка');

    await ui.dblclick(cell('Баллы'), 'двойной щелчок по «Баллы»');
    await ui.waitFor(`document.activeElement === ${input}`, 'поле в ячейке');
    assert.equal(await ui.evaluate(`!!${drawer}`), false, 'карточка не открылась');
    // Первый PATCH с этой отметки — уже с верным числом: с ошибкой запрос не уходит.
    const m = ui.mark();
    await ui.type(input, 'много');
    await ui.press('Enter');
    await ui.waitFor(`${edit}?.textContent.includes('Нужно число')`, 'ошибка под ячейкой');
    await ui.type(input, '7,5');
    await ui.press('Tab');
    const patch = await ui.request(m, 'PATCH', rec.id);
    assert.equal(patch.status, 200);
    assert.deepEqual(Object.values(patch.json.values), [7.5], 'уходит только это поле');
    await ui.waitFor(`document.activeElement === ${input} && ${input}.value === 'почта'`, 'Tab — следующая ячейка');
    assert.match(await ui.text(cell('Баллы')), /7,5/);

    await ui.type(input, 'не сохранять');
    await ui.press('Escape');
    await ui.waitFor(`!${edit} && ${cell('Канал')}.textContent.trim() === 'почта'`, 'Esc — отмена');

    // Запись тем временем изменил другой: версия на экране старая.
    const now = await api('GET', `/api/v1/register-records/${rec.id}`);
    await api('PATCH', `/api/v1/register-records/${rec.id}`, { version: now.version, values: { [reg.fields.find((f) => f.label === 'Канал').id]: 'телефон' } });
    await ui.dblclick(cell('Баллы'), 'снова «Баллы»');
    await ui.type(input, '9');
    await ui.press('Enter');
    await ui.waitFor(`${edit}?.textContent.includes('изменил другой пользователь')`, '409 — у ячейки');
    await ui.click($.button('Перечитать', edit));
    await ui.waitFor(`${cell('Канал')}.textContent.trim() === 'телефон' && ${input}.value === '7,5'`, 'свежие значения');
    await ui.press('Escape');
    await ui.waitFor(`!${edit}`, 'правка закрыта');
    await ui.click(cell('Баллы'), 'одинарный щелчок');
    await ui.waitFor(`!!${drawer}?.querySelector('form.recform')`, 'карточка');
  });

  it('меню столбца: скрыть и вернуть; «Аналитика» открывает записи с фильтром; «История» — все записи (1.18.1)', async () => {
    const reg = await makeRegister('вкладки', [{ label: 'Уровень', type: 'select', options: ['Высокий', 'Низкий'], analyticsRole: 'dimension' }]);
    await makeRecord(reg, { Наименование: 'Важная', Уровень: 'Высокий' });
    await makeRecord(reg, { Наименование: 'Без уровня' });
    await openReg(reg, 'records');
    const th = `[...document.querySelectorAll('table.recs thead th')].find((t) => t.textContent.trim().startsWith('Уровень'))`;
    await ui.waitFor(`!!${th}`, 'столбец');
    await ui.click(`${th}.querySelector('.th-menu')`, 'меню столбца');
    await ui.click($.button('Скрыть столбец'));
    await ui.waitFor(`!${th}`, 'столбец скрыт');
    await ui.reload('скрытый столбец запоминается');
    await ui.waitFor(`!!${recRow('Важная')} && !${th}`, 'и после обновления');
    await ui.click(`document.querySelector('button[aria-label="Столбцы таблицы"]')`);
    await ui.click($.button('Показать все'));
    await ui.waitFor(`!!${th}`, 'столбец вернулся');
    await ui.click($.button('Готово'));

    await ui.click(tab('Аналитика'));
    const bar = `[...document.querySelectorAll('[data-testid=register-analytics] a')].find((a) => a.textContent.startsWith('Высокий'))`;
    await ui.waitFor(`${bar}?.querySelector('.bar-n').textContent === '1'`, 'распределение');
    await ui.click(bar, '«Высокий»');
    await ui.waitFor(`!!document.querySelector('[data-testid=record-filter]') && !!${recRow('Важная')} && !${recRow('Без уровня')}`, 'записи с фильтром');

    await ui.click(tab('История'));
    const hist = `document.querySelector('[data-testid=register-history]')`;
    await ui.waitFor(`${hist}?.querySelectorAll('.hist-item').length === 2 && ${hist}.querySelector('.hist-item').textContent.includes('Без уровня')`, 'новые сверху');
    await ui.click(`${hist}.querySelector('.hist-item button')`);
    await ui.waitFor(`${drawer}?.textContent.includes('Без уровня')`, 'из истории — в карточку');
  });

  it('архив, возврат и удаление записи', async () => {
    await makeRecord(base, { Наименование: 'Удаляемая запись' });
    await openReg(base, 'records');
    await ui.click(recRow('Удаляемая запись'), 'строка «Удаляемая запись»');
    await ui.waitFor(`!!${drawer}?.querySelector('form.recform')`, 'карточка');
    await act('В архив', drawer, 'POST', '/archive');
    await ui.waitFor(`${drawer}?.textContent.includes('В архиве')`, 'в архиве');
    await act('Вернуть из архива', drawer, 'POST', '/restore');
    await ui.click($.button('Удалить запись', drawer));
    // Причина обязательна (1.6.1): без неё кнопка неактивна; «Другое» — только с текстом.
    const zone = `${drawer}.querySelector('.danger-zone')`;
    await ui.waitFor(`!!${zone}?.querySelector('select[aria-label="Причина удаления"]')`, 'зона удаления');
    assert.ok(await ui.evaluate(`!${$.button('Удалить', zone)}`), 'без причины удалить нельзя'); // $.button находит только активные
    await ui.select(`${zone}.querySelector('select[aria-label="Причина удаления"]')`, 'other');
    assert.ok(await ui.evaluate(`!${$.button('Удалить', zone)}`), '«Другое» без текста'); // $.button находит только активные
    await ui.type(`${zone}.querySelector('textarea[aria-label="Описание причины"]')`, 'Создана сквозным тестом');
    await act('Удалить', zone, 'POST', '/delete', 204);
    await ui.waitFor(`!${drawer} && !${recRow('Удаляемая запись')}`, 'запись удалена');
  });
});

describe('Массовые действия', () => {
  it('галочки: архивировать выбранные, «Архив» и вернуть, удалить выбранные, «Удалить все записи» с названием реестра', async () => {
    const reg = await api('POST', '/api/v1/registers', { name: `Массово E2E-${RUN}` });
    created.push(reg);
    for (let i = 1; i <= 5; i++) await makeRecord(reg, { Наименование: `Пакет ${i}` });
    await openReg(reg, 'records');
    const box = (text) => `${recRow(text)}?.querySelector('.pick-col input')`;
    const bar = `document.querySelector('.bulk-bar')`;
    const dlg = `document.querySelector('.bulk-dialog')`;
    const previewHas = (text) => `!!${dlg}?.querySelector('[data-testid=bulk-preview]')?.textContent.includes(${JSON.stringify(text)})`;
    const resultIs = (text) => `${dlg}?.querySelector('[data-testid=bulk-result]')?.textContent === ${JSON.stringify(text)}`;

    await ui.click(box('Пакет 1'), 'галочка «Пакет 1»');
    await ui.click(box('Пакет 2'), 'галочка «Пакет 2»');
    await ui.waitFor(`${bar}?.textContent.includes('Выбрано: 2')`, 'выбрано 2');
    assert.equal(await ui.evaluate(`!!${drawer}`), false, 'щелчок по галочке не открывает карточку');

    await ui.click($.button('Архивировать выбранные', bar));
    await ui.waitFor(previewHas('Уйдёт в архив: 2 записи'), 'предпросмотр архивации');
    await act('Архивировать', dlg, 'POST', '/bulk-archive/apply');
    await ui.waitFor(resultIs('В архив 2'), 'итог архивации');
    await ui.click($.button('Готово', dlg));
    await ui.waitFor(`!${dlg} && !${recRow('Пакет 1')} && !${bar}`, 'записи ушли в архив, выбор снят');

    await ui.click($.button('Архив'), '«Архив»');
    await ui.waitFor(`!!${recRow('Пакет 1')} && !!${recRow('Пакет 2')} && !${recRow('Пакет 3')}`, 'в архиве — только архивные');
    await ui.click(`document.querySelector('table.recs thead .pick-col input')`, 'выбрать все на странице');
    await ui.click($.button('Вернуть выбранные', bar));
    await ui.waitFor(previewHas('Вернётся из архива: 2 записи'), 'предпросмотр возврата');
    await act('Вернуть', dlg, 'POST', '/bulk-archive/apply');
    await ui.waitFor(resultIs('Возвращено 2'), 'итог возврата');
    await ui.click($.button('Готово', dlg));
    await ui.click($.button('← К записям'), '«К записям»');
    await ui.waitFor(`!!${recRow('Пакет 1')} && !!${recRow('Пакет 5')}`, 'записи снова действующие');

    await ui.click(box('Пакет 5'), 'галочка «Пакет 5»');
    await ui.click($.button('Удалить выбранные', bar));
    await ui.waitFor(previewHas('Будет удалено: 1 запись'), 'предпросмотр удаления');
    await ui.select(`${dlg}.querySelector('select[aria-label="Причина удаления"]')`, 'duplicate');
    await act('Удалить', dlg, 'POST', '/bulk-delete/apply');
    await ui.waitFor(resultIs('Удалено 1'), 'итог удаления');
    await ui.click($.button('Готово', dlg));
    await ui.waitFor(`!${recRow('Пакет 5')} && !!${recRow('Пакет 4')}`, 'запись удалена');

    await ui.click(`document.querySelector('.reg-bar .menu-btn')`, 'меню реестра');
    await ui.click(`[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent === 'Удалить все записи…')`, '«Удалить все записи…»');
    await ui.waitFor(previewHas('Будет удалено: 4 записи'), 'предпросмотр «Удалить все»');
    assert.ok(await ui.evaluate(`!${$.button('Удалить все записи', dlg)}`), 'без названия реестра кнопка неактивна');
    await ui.type(`${dlg}.querySelector('input[aria-label="Название реестра"]')`, reg.name);
    await ui.select(`${dlg}.querySelector('select[aria-label="Причина удаления"]')`, 'wrong_import');
    await act('Удалить все записи', dlg, 'POST', '/delete-all/apply');
    await ui.waitFor(resultIs('Удалено 4'), 'итог «Удалить все»');
    await ui.click($.button('Готово', dlg));
    await ui.waitFor(`document.querySelector('table.recs tbody')?.textContent.includes('Записей пока нет')`, 'реестр пуст');
  });
});

describe('Автоматизации и их задачи', () => {
  it('удаление правила: «Задачи, созданные им (N)» → в архив; журнал запусков; доска: фильтр по правилу и «Архивировать выбранные»', async () => {
    const reg = await api('POST', '/api/v1/registers', { name: `Правила E2E-${RUN}` });
    created.push(reg);
    const status = fieldOf(reg, 'Статус');
    const inWork = status.options.find((o) => o.label === 'В работе').id;
    const owner = await api('POST', `/api/v1/registers/${reg.id}/fields`, { label: 'Ответственный', type: 'user' });
    const ownerId = fieldOf(owner, 'Ответственный').id;
    const rule = (title) => api('POST', `/api/v1/registers/${reg.id}/automations`, {
      condition: { kind: 'equals', fieldId: status.id, optionId: inWork },
      action: { eventType: title, recipients: [{ kind: 'field', fieldId: ownerId }] },
    });
    const r1 = await rule('notify');
    // Эскалация — своя линия: два правила одной линии с 1.17.0 дают одну задачу на запись (ADR-0057).
    const r2 = await rule('escalate');
    for (let i = 1; i <= 2; i++) {
      await api('POST', `/api/v1/registers/${reg.id}/records`, { values: { [fieldOf(reg, 'Наименование').id]: `Правило ${i} E2E-${RUN}`, [status.id]: inWork, [ownerId]: me.id } });
    }
    await api('POST', `/api/v1/registers/${reg.id}/automations/run`);
    const tasksOf = async (ruleId, archived) => (await api('GET', `/api/v1/tasks?automationId=${ruleId}&archived=${archived}`)).items;
    assert.equal((await tasksOf(r1.id, false)).length, 2);
    assert.equal((await tasksOf(r2.id, false)).length, 2);

    await openReg(reg, 'automation');
    const ruleRow = (text) => `[...document.querySelectorAll('table.rules-tbl tbody tr')].find((tr) => tr.textContent.includes(${JSON.stringify(text)}))`;
    const dlg = `document.querySelector('.bulk-dialog')`;
    await ui.click($.button('Удалить', ruleRow('Уведомить')), '«Удалить» у правила «Уведомить»');
    await ui.waitFor(`${dlg}?.querySelector('[data-testid=rule-tasks]')?.textContent.includes('Задачи, созданные им: 2')`, 'задачи правила');
    assert.equal(await ui.evaluate(`${dlg}.querySelector('input[name=rt]').checked`), true, 'по умолчанию — оставить');
    await ui.click(`[...${dlg}.querySelectorAll('label.check')].find((l) => l.textContent.includes('Отправить в архив'))?.querySelector('input')`, '«Отправить в архив»');
    await ui.waitFor(`${dlg}.querySelector('[data-testid=rule-tasks-affected]')?.textContent.includes('Затронет задач: 2')`, 'затронет 2');
    await act('Удалить правило', dlg, 'POST', `/register-automations/${r1.id}/delete`);
    await ui.waitFor(`!${dlg} && !${ruleRow('Уведомить')}`, 'правило удалено');
    assert.equal((await tasksOf(r1.id, true)).length, 2, 'задачи правила — в архиве');

    // Журнал запусков: прогон «Проверить сейчас» с автором.
    await ui.click(`[...document.querySelectorAll('details.run-log summary')][0]`, 'журнал запусков');
    await ui.waitFor(`[...document.querySelectorAll('details.run-log tbody tr')].some((tr) => tr.textContent.includes('«Проверить сейчас»'))`, 'строка запуска');

    // Список задач (1.16.0): только задачи второго правила, выбрать обе и в архив массовым действием.
    await ui.goto(`/tasks?mode=list&automation=${r2.id}`);
    const lrows = `document.querySelectorAll('[data-testid=task-list] tbody tr[data-task]')`;
    await ui.waitFor(`${lrows}.length === 2`, 'две задачи правила');
    await ui.click(`document.querySelector('[data-testid=task-list] thead input[type=checkbox]')`, 'выбрать все');
    await ui.waitFor(`document.querySelector('.tl-bulk')?.textContent.includes('Выбрано: 2')`, 'выбрано 2');
    assert.equal(await ui.evaluate(`location.search.includes('task=')`), false, 'выбор не открывает карточку');
    await ui.click($.button('В архив', `document.querySelector('.tl-bulk')`));
    const mArch = ui.mark();
    await ui.click($.button('Изменить 2'), 'подтвердить');
    assert.equal((await ui.request(mArch, 'POST', '/tasks/bulk/archive')).status, 200);
    await ui.waitFor(`${lrows}.length === 0`, 'задачи ушли в архив');
    assert.equal((await tasksOf(r2.id, true)).length, 2);
  });
});

describe('Excel', () => {
  it('экспорт, затем импорт с предпросмотром и применением', async () => {
    const reg = await makeRegister('Excel', [{ label: 'Баллы', type: 'number' }, { label: 'Ответственный', type: 'user' }]);
    await makeRecord(reg, { Наименование: 'CVE-2026-0001', Баллы: 7.5, Ответственный: 'me' });
    await openReg(reg, 'records');
    let m = ui.mark();
    await ui.click($.button('Экспорт в Excel'));
    const exp = await ui.request(m, 'GET', `/registers/${reg.id}/export`);
    assert.equal(exp.status, 200);

    // Файл, как его заполнит ДИКТ: та же выгрузка, полученная в браузере с cookie сессии.
    const b64 = await ui.evaluate(`fetch('/api/v1/registers/${reg.id}/export').then((r) => r.arrayBuffer())
      .then((b) => { let s = ''; new Uint8Array(b).forEach((x) => { s += String.fromCharCode(x); }); return btoa(s); })`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(b64, 'base64'));
    const ws = wb.getWorksheet('Реестр');
    const header = [];
    ws.getRow(1).eachCell((c, n) => { header[n] = String(c.value); });
    const col = (h) => {
      const n = header.indexOf(h);
      assert.ok(n > 0, `в выгрузке нет колонки «${h}»; есть: ${header.filter(Boolean).join(', ')}`);
      return n;
    };
    assert.equal(ws.getRow(2).getCell(col('Ответственный')).value, `${me.fullName} (${me.login})`, 'сотрудник выгружается как «ФИО (логин)»');
    ws.getRow(2).getCell(col('Баллы')).value = 9;
    const added = ws.addRow([]);
    added.getCell(col('Наименование')).value = 'Из Excel';
    added.getCell(col('Ответственный')).value = `Кто угодно (${me.login})`;
    ws.addRow([999, 'Неизвестный ID']);
    const file = join(tmp, `импорт ${RUN}.xlsx`);
    writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));

    m = ui.mark();
    await ui.setFiles('input[aria-label="Файл импорта"]', [file]);
    const prev = await ui.request(m, 'POST', `/registers/${reg.id}/file-imports`);
    assert.equal(prev.status, 201);
    await ui.waitFor(`!!document.querySelector('[role=dialog] .imp-kpis')`, 'окно предпросмотра');
    assert.match(await ui.text(`document.querySelector('[role=dialog] .imp-kind')`), /распознан как Выгрузка реестра/);
    const kpis = await ui.evaluate(`[...document.querySelectorAll('.imp-kpis > div')].map((d) => d.textContent)`);
    assert.deepEqual(kpis, ['1добавится', '1изменится', '0без изменений', '1строк с ошибками']);
    assert.match(await ui.text(`document.querySelector('.imp-errors')`), /Записи с ID 999 нет в реестре/);

    m = ui.mark();
    await ui.click(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.startsWith('Применить'))`);
    const applied = await ui.request(m, 'POST', '/apply');
    assert.equal(applied.status, 200);
    await ui.waitFor(`!document.querySelector('[role=dialog]') && !!${recRow('Из Excel')}`, 'новая запись из Excel');
    assert.match(await ui.text(recRow('CVE-2026-0001')), /9/);
  });
});

describe('Сотрудник ИБ и сотрудник другой структуры (ADR-0060)', () => {
  it('справочник → поле → запись; «Новый тип» — весь список с причинами; многострочное — причина сразу; текст → сотрудник', async () => {
    const who = `Петров Пётр ${RUN}`;
    await ui.goto('/settings/catalogs?c=external_staff');
    const staffForm = `document.querySelector('form.cat-add')`;
    await ui.waitFor(`!!${staffForm}`, 'форма справочника');
    await ui.type($.field('ФИО', staffForm), who);
    await ui.type($.field('Структура', staffForm), 'Казначейство');
    await ui.type($.field('Должность', staffForm), 'Аналитик');
    await act('Добавить', staffForm, 'POST', '/catalogs/external_staff/items', 201);
    await ui.waitFor(`document.querySelector('table.cat-tbl tbody')?.textContent.includes(${JSON.stringify(who)})`, 'сотрудник в справочнике');

    const reg = await makeRegister('сотрудники', [{ label: 'Источник', type: 'text' }, { label: 'Пустое', type: 'text' }, { label: 'Длинное', type: 'text', settings: { text: { multiline: true } } }]);
    await openReg(reg, 'fields');
    const names = (expr) => ui.evaluate(`[...${expr}.options].map((o) => o.textContent.split(' — ')[0])`);
    const inAdd = await names($.field('Тип', addForm));
    await addField('Заявитель', 'staff');
    await ui.waitFor(`${addForm}.querySelector('[data-testid=staff-hint]')?.textContent.includes('Сотрудники других структур')`, 'подсказка о справочнике');
    const sent = await submitField('Заявитель');
    assert.deepEqual([JSON.parse(sent.body).type, JSON.parse(sent.body).catalogCode], ['catalog', 'external_staff']);
    assert.match(await ui.text(fieldRow('Заявитель')), /Сотрудник другой структуры/);

    const staff = (await api('GET', '/api/v1/catalogs/external_staff/items')).items.find((i) => i.value === who);
    const full = await api('GET', `/api/v1/registers/${reg.id}`);
    await makeRecord(full, { Наименование: 'Заявка', Источник: who });
    await openReg(reg, 'records');
    await ui.click(recRow('Заявка'));
    await ui.waitFor(`!!${drawer}`, 'карточка');
    await ui.select(cardInput('Заявитель'), staff.id);
    await act('Сохранить', drawer, 'PATCH', '/register-records/');
    await ui.waitFor(`${recRow('Заявка')}?.textContent.includes(${JSON.stringify(`${who}, Казначейство`)})`, '«ФИО, структура» в таблице');

    // Один список в обоих местах; недоступные видны с причиной.
    await openReg(reg, 'fields');
    await openField('Источник');
    await ui.click($.button('Сменить тип', fieldDrawer));
    const typeSel = `${fieldDrawer}.querySelector('.type-change select')`;
    await ui.waitFor(`!!${fieldDrawer}.querySelector('.type-change select')`, 'список типов');
    assert.deepEqual(await names(typeSel), inAdd);
    assert.deepEqual(await ui.evaluate(`[...${typeSel}.options].filter((o) => o.disabled).map((o) => o.textContent)`), [
      'Текст — сейчас', 'Вычисляемое — только новым полем', 'Решение другого отдела — только новым полем', 'Значение справочника — поле заполнено', 'Файл — только новым полем', 'Связь с записью — только новым полем',
    ]);
    await ui.select(typeSel, 'staff');
    await ui.waitFor(`${fieldDrawer}.querySelector('.type-change table')?.textContent.includes(${JSON.stringify(`${who}, Казначейство`)})`, 'предпросмотр «было → станет»');
    const m = ui.mark();
    await ui.click(`[...${fieldDrawer}.querySelectorAll('.type-change button')].find((b) => b.textContent.startsWith('Сменить тип'))`);
    assert.equal((await ui.request(m, 'POST', '/type')).status, 200);
    await ui.waitFor(`${fieldRow('Источник')}?.textContent.includes('Сотрудник другой структуры')`, 'тип изменён');
    await closeField();

    await openField('Длинное');
    await ui.click($.button('Сменить тип', fieldDrawer));
    await ui.waitFor(`${fieldDrawer}.querySelector('.type-change [role=alert]')?.textContent.includes('Многострочный текст')`, 'причина видна сразу');
    await ui.click($.button('Отмена', fieldDrawer));
    await closeField();

    // Пустое поле — можно и в «Значение справочника», с выбором справочника.
    await openField('Пустое');
    await ui.click($.button('Сменить тип', fieldDrawer));
    await ui.waitFor(`!!${fieldDrawer}.querySelector('.type-change select')`, 'список типов');
    await ui.select(typeSel, 'catalog');
    await ui.select(`${fieldDrawer}.querySelectorAll('.type-change select')[1]`, 'systems');
    await ui.waitFor(`${fieldDrawer}.querySelector('.type-change .note')?.textContent.includes('Изменится записей: 0')`, 'предпросмотр');
    const m2 = ui.mark();
    await ui.click(`[...${fieldDrawer}.querySelectorAll('.type-change button')].find((b) => b.textContent.startsWith('Сменить тип'))`);
    assert.equal((await ui.request(m2, 'POST', '/type')).status, 200);
    await ui.waitFor(`${fieldRow('Пустое')}?.textContent.includes('Значение справочника')`, 'тип изменён');
    await closeField();
  });
});

describe('Смена типа и архив поля', () => {
  it('панель поля: число → текст с предпросмотром; архив поля с данными; удаление поля без данных; архив реестра', async () => {
    const reg = await makeRegister('тип', [{ label: 'Баллы', type: 'number' }, { label: 'Комментарий ДИКТ', type: 'text' }]);
    await makeRecord(reg, { Наименование: 'Запись с данными', Баллы: 5, 'Комментарий ДИКТ': 'есть данные' });
    await openReg(reg, 'fields');
    await openField('Баллы');
    await ui.click($.button('Сменить тип', fieldDrawer));
    await ui.waitFor(`${fieldDrawer}?.querySelector('.type-change .note')?.textContent.includes('Изменится записей: 1')`, 'предпросмотр смены типа');
    let m = ui.mark();
    await ui.click(`[...${fieldDrawer}.querySelectorAll('.type-change button')].find((b) => b.textContent.startsWith('Сменить тип'))`);
    const t = await ui.request(m, 'POST', '/type');
    assert.equal(t.status, 200);
    await ui.waitFor(`${fieldRow('Баллы')}?.textContent.includes('Текст')`, 'тип изменён');
    await closeField();

    await openField('Комментарий ДИКТ');
    await act('В архив', fieldDrawer, 'POST', '/archive');
    await ui.waitFor(`${fieldRow('Комментарий ДИКТ')}?.textContent.includes('В архиве')`, 'поле в архиве');
    await closeField();

    await addField('Временное', 'text');
    await submitField('Временное');
    await openField('Временное');
    await ui.click($.button('Удалить поле', fieldDrawer));
    await act('Удалить', `${fieldDrawer}.querySelector('.danger-zone')`, 'POST', '/delete');
    await ui.waitFor(`!${fieldRow('Временное')} && !${fieldDrawer}`, 'поле удалено, панель закрыта');

    m = ui.mark();
    await ui.click(`document.querySelector('button[aria-label="Действия реестра"]')`);
    await ui.click(`[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent === 'В архив')`);
    assert.equal((await ui.request(m, 'POST', `/registers/${reg.id}/archive`)).status, 200);
    await ui.waitFor(`document.querySelector('.reg-bar h1')?.textContent.includes('архив')`, 'реестр в архиве');
  });
});
