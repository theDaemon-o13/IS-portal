// Сквозной тест «Дежурство SOC» (1.15.0, ADR-0054): мастер нового графика → сетка с клавиатуры → «Подобрать замену» →
// «По дням». Дежурные вымышленные («Тестов А.», «Примеров Б.», «Образцов В.», «Пробный Г.»), логины с меткой прогона.
// Право duty.manage выдаётся роли «Супер-администратор» на время прогона и снимается в конце.
//
//   npm run test:e2e -- e2e/duty.e2e.mjs
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { $, launchBrowser, portalToday } from './browser.mjs';
import { tempFile, tinyPdf } from './files.mjs';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const LOGIN = process.env.E2E_LOGIN;
const PASSWORD = process.env.E2E_PASSWORD;
const RUN = `e2e${Date.now().toString(36)}`;
const PEOPLE = [
  ['Тестов Алексей Иванович', 'Тестов А.'],
  ['Примеров Борис Петрович', 'Примеров Б.'],
  ['Образцов Виктор Сергеевич', 'Образцов В.'],
  ['Пробный Глеб Андреевич', 'Пробный Г.'],
];

let ui;
let navSeq = 0;
let superRole;
let granted = false;
let scheduleId;
const users = [];

async function call(method, path, body) {
  return ui.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify(body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })})
    .then(async (r) => ({ status: r.status, text: await r.text() }))`);
}
async function api(method, path, body) {
  const res = await call(method, path, body);
  assert.ok(res.status >= 200 && res.status < 300, `${method} ${path} → ${res.status} ${res.text}`);
  return res.text ? JSON.parse(res.text) : null;
}

const issues = `document.querySelector('section[aria-label="Что исправить"]')`;
const status = `document.querySelector('.duty-status')`;

/** Войти через форму; при первом входе — смена временного пароля. Возвращает действующий пароль. */
async function loginAs(login, password) {
  await call('POST', '/api/v1/auth/logout');
  await ui.goto(`/login?n=${++navSeq}`);
  await ui.type(`document.querySelector('input[name=username]')`, login);
  await ui.type(`document.querySelector('input[name=password]')`, password);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, `вход ${login}`);
  if (await ui.evaluate(`location.pathname === '/change-password'`)) {
    const next = `Деж-${RUN.slice(3)}-Zq9!`;
    await ui.type(`document.querySelector('input[autocomplete=current-password]')`, password);
    await ui.type(`document.querySelectorAll('input[autocomplete=new-password]')[0]`, next);
    await ui.type(`document.querySelectorAll('input[autocomplete=new-password]')[1]`, next);
    await ui.click($.button('Сменить пароль'));
    await ui.waitFor(`location.pathname !== '/change-password'`, `смена пароля ${login}`);
    return next;
  }
  return password;
}

/** Закрыть пробел из «Что исправить» кандидатом, кроме дежурного skip (короткое имя). */
async function replaceFirstGap(skip) {
  await ui.click($.button('Подобрать замену', issues), 'подобрать замену');
  await ui.waitFor(`document.querySelectorAll('.duty-cand li').length > 0`, 'кандидаты');
  const mark = ui.mark();
  const li = `[...document.querySelectorAll('.duty-cand li')].find((x) => !x.querySelector('b').textContent.startsWith(${JSON.stringify(skip ?? '—')}))`;
  await ui.click($.button('Поставить', li), 'поставить');
  await ui.request(mark, 'PUT', `/api/v1/duty/schedules/${scheduleId}/cells`);
}
const cellSel = (r, cls) => `document.querySelector('td.dg-half${cls}[data-r="${r}"]')`;

before(async () => {
  assert.ok(LOGIN && PASSWORD, 'Задайте E2E_LOGIN и E2E_PASSWORD');
  ui = await launchBrowser({ baseUrl: BASE });
  await ui.goto(`/login?n=${++navSeq}`);
  await ui.type(`document.querySelector('input[name=username]')`, LOGIN);
  await ui.type(`document.querySelector('input[name=password]')`, PASSWORD);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, 'вход');
  const roles = (await api('GET', '/api/v1/roles')).items;
  superRole = roles.find((r) => r.code === 'super_admin');
  const staff = roles.find((r) => r.code === 'ib_staff');
  assert.ok(superRole && staff, 'системные роли');
  if (!superRole.permissions.includes('duty.manage')) {
    await api('PUT', `/api/v1/roles/${superRole.id}/permissions/duty.manage`, { granted: true });
    granted = true;
  }
  for (const [fullName] of PEOPLE) {
    const r = await api('POST', '/api/v1/users', { login: `${RUN}.${users.length + 1}`, fullName, position: 'Тестовая должность', roleIds: [staff.id] });
    users.push({ id: r.user.id, fullName, login: r.user.login, password: r.temporaryPassword });
  }
});

after(async () => {
  if (scheduleId) await call('POST', `/api/v1/duty/schedules/${scheduleId}/archive`, { version: (await api('GET', `/api/v1/duty/schedules/${scheduleId}`)).version });
  const all = users.length ? (await api('GET', '/api/v1/users?limit=200')).items : [];
  for (const u of users) {
    const cur = all.find((x) => x.id === u.id);
    if (cur) await call('POST', `/api/v1/users/${u.id}/disable`, { version: cur.version });
  }
  if (granted) await call('PUT', `/api/v1/roles/${superRole.id}/permissions/duty.manage`, { granted: false });
  ui?.close();
});

const FIXTURE = new URL('../../backend/test/fixtures/duty-form-2026-12.xlsx', import.meta.url).pathname;

describe('Дежурство SOC', () => {
  it('импорт утверждённой формы: декабрь 21–31 из файла, ФИО сопоставлены по подсказке, график сразу «Утверждён»', async () => {
    await ui.goto(`/duty?n=${++navSeq}`);
    await ui.click($.button('Импортировать утверждённый'), 'импорт');
    await ui.setFiles('.modal input[type=file]', [FIXTURE]);
    await ui.waitFor(`document.querySelector('[data-testid=import-preview]')?.textContent.includes('21.12.2026–31.12.2026')`, 'предпросмотр импорта');
    const matched = await ui.evaluate(`[...document.querySelectorAll('.di-rows select')].map((s) => s.value)`);
    assert.deepEqual(matched, users.map((u) => u.id), 'все четыре строки сопоставлены по подсказке');
    const mark = ui.mark();
    await ui.click($.button('Импортировать', `document.querySelector('.modal')`), 'импортировать');
    const req = await ui.request(mark, 'POST', '/api/v1/duty/import');
    assert.equal(req.status, 201);
    await ui.waitFor(`document.querySelector('.duty-status')?.textContent.includes('Утверждён') && document.querySelector('.duty-status').textContent.includes('импортирован')`, 'утверждён, импортирован');
    await ui.waitFor(`[...document.querySelectorAll('.duty-tabs [role=tab]')].some((t) => t.textContent.includes('Декабрь 2026 (с 21)'))`, 'вкладка декабря');
    // Сегодня: дата рядом с названием — всегда; столбец обведён, только если день входит в график (21–31 декабря).
    const today = portalToday();
    const inside = today >= '2026-12-21' && today <= '2026-12-31';
    assert.match(await ui.text(`document.querySelector('[data-testid=duty-today]')`), new RegExp(`^Сегодня: ${Number(today.slice(8))} `));
    assert.deepEqual(await ui.evaluate(`[...document.querySelectorAll('.dg-day.today .dg-n')].map((x) => x.textContent)`), inside ? [String(Number(today.slice(8)))] : []);
    await ui.click($.button('По дням'), 'по дням');
    await ui.waitFor(`!!document.querySelector('.duty-days')`, 'вид по дням');
    assert.deepEqual(await ui.evaluate(`[...document.querySelectorAll('.duty-days li[aria-current=date]')].map((x) => x.dataset.testid)`), inside ? [`day-${today}`] : []);
    await ui.click($.button('Сетка'), 'сетка');
  });

  it('замена в утверждённом графике: щелчок по смене → кто заменяет → видна в сетке и «По дням», график прежний; отмена', async () => {
    const dec = await ui.evaluate(`new URLSearchParams(location.search).get('s')`);
    const path = `/api/v1/duty/schedules/${dec}`;
    const before = await api('GET', path);
    const day = before.shifts.find((x) => x.code === 'day');
    const slot = before.cells.find((c) => c.date === '2026-12-24' && c.shiftId === day.id);
    const cell = (u) => `document.querySelector('[data-testid="cell-2026-12-24-${u}-day"]')`;
    const modal = `document.querySelector('.modal')`;
    await ui.evaluate(`${cell(slot.userId)}.scrollIntoView({ block: 'center', inline: 'center' })`);
    await ui.click(cell(slot.userId), 'смена 24-го');
    await ui.waitFor(`document.querySelectorAll('.duty-sub-who input').length === 3`, 'кто заменяет');
    // Короткий отдых — кнопка открывается только после согласования.
    const { items } = await api('GET', `${path}/substitutes?date=2026-12-24&shiftId=${day.id}&fromUserId=${slot.userId}`);
    const short = items.find((i) => i.shortRest);
    assert.ok(short, 'есть кандидат с коротким отдыхом');
    await ui.click(`document.querySelector('.duty-sub-who input[value="${short.userId}"]')`, 'кандидат');
    await ui.waitFor(`!!document.querySelector('.modal input[type=checkbox]')`, 'согласование отдыха');
    const save = $.button('Поставить замену', modal);
    assert.equal(await ui.evaluate(`document.querySelector('.modal .btn.primary').disabled`), true, 'без согласования нельзя');
    await ui.click(`document.querySelector('.modal input[type=checkbox]')`, 'согласовано');
    await ui.type(`document.querySelector('[aria-label="Комментарий к замене"]')`, 'по просьбе');
    let mark = ui.mark();
    await ui.click(save, 'поставить замену');
    assert.equal((await ui.request(mark, 'POST', `${path}/substitutions`)).status, 201);
    await ui.waitFor(`${cell(slot.userId)}.classList.contains('sub-out') && ${cell(short.userId)}.classList.contains('sub-in')`, 'замена в сетке');
    const panel = `document.querySelector('section[aria-label="Замены"]')`;
    await ui.waitFor(`${panel}.textContent.includes('«День» 24.12') && ${panel}.textContent.includes('по просьбе')`, 'блок «Замены»');
    await ui.click($.button('По дням'), 'по дням');
    await ui.waitFor(`document.querySelector('[data-testid="day-2026-12-24"]').textContent.includes('в графике')`, 'замена по дням');
    await ui.click($.button('Сетка'), 'сетка');
    const during = await api('GET', path);
    assert.deepEqual([during.cells, during.version, during.status], [before.cells, before.version, 'approved'], 'график не изменился');

    await ui.click($.button('Отменить', panel), 'отменить замену');
    await ui.type(`document.querySelector('[aria-label="Причина отмены"]')`, 'передумали');
    mark = ui.mark();
    await ui.click($.button('Отменить замену', modal), 'подтвердить отмену');
    assert.equal((await ui.request(mark, 'POST', '/cancel')).status, 200);
    await ui.waitFor(`!document.querySelector('.sub-in, .sub-out') && ${panel}.textContent.includes('Отменённые: 1')`, 'замена отменена');
  });

  it('мастер: четыре дежурных, цикл «Н, Д, —, —», предпросмотр без пробелов, черновик', async () => {
    await ui.goto(`/duty?n=${++navSeq}`);
    await ui.waitFor(`[...document.querySelectorAll('nav a')].some((a) => a.textContent.includes('Дежурство SOC'))`, 'пункт меню');
    await ui.click(`[...document.querySelectorAll('a')].find((a) => a.textContent.trim() === '+ Новый график' || a.textContent.includes('новый график'))`, 'новый график');
    await ui.waitFor(`location.pathname === '/duty/new' && !!document.querySelector('.dw-steps')`, 'мастер');
    assert.deepEqual(await ui.evaluate(`[...document.querySelectorAll('.dw-step')].map((b) => b.textContent.replace(/^\\d+/, ''))`), ['Н', 'Д', '—', '—']);
    // Дежурные подставлены из декабря. Убрать последнего и вернуть его через «Добавить дежурного»: список после выбора
    // сбрасывается на подсказку — ждём строку дежурного, а не выбранное значение.
    await ui.waitFor(`document.querySelectorAll('.dw-members li').length === 4`, 'дежурные из декабря');
    // Предпросмотр приходит через 250 мс с лишним и вставляет строки над списком: щелчок до него уходит мимо.
    await ui.waitFor(`!!document.querySelector('.dw-rests li')`, 'предпросмотр ротации');
    const last = users[3];
    await ui.click(`document.querySelector('[aria-label^="Убрать: Пробный"]')`, 'убрать последнего');
    await ui.waitFor(`document.querySelectorAll('.dw-members li').length === 3`, 'три дежурных');
    const addCb = `((el) => el?.matches('[role=combobox]') ? el : el?.closest('.ui-sel')?.querySelector(':scope > [role=combobox]'))(document.querySelector('[aria-label="Добавить дежурного"]'))`;
    await ui.click(addCb, 'открыть «Добавить дежурного»');
    await ui.click(`document.getElementById(${addCb}.getAttribute('aria-controls'))?.querySelector('[role=option][data-value="${last.id}"]')`, `добавить ${last.fullName}`);
    await ui.waitFor(`document.querySelectorAll('.dw-members li').length === 4`, 'четыре дежурных');
    // Январь продолжает цикл импортированного декабря.
    await ui.waitFor(`[...document.querySelectorAll('.dw-members li')].every((li) => li.textContent.includes('Цикл продолжен с графика за декабрь'))`, 'цикл продолжен');
    await ui.waitFor(`document.querySelector('[data-testid=wizard-checks]')?.textContent.includes('все сутки закрыты')`, 'предпросмотр без пробелов');
    // Отдых в цикле: ночь → день 24 ч, день → ночь 48 ч.
    const rests = await ui.text(`document.querySelector('.dw-rests')`);
    assert.match(rests, /отдых 24 ч/);
    assert.match(rests, /отдых 48 ч/);
    // «Ниже» меняет порядок строк.
    await ui.click($.button('Ниже', `document.querySelector('.dw-members li')`), 'ниже');
    await ui.waitFor(`document.querySelector('.dw-members li b')?.textContent === ${JSON.stringify(PEOPLE[1]?.[0])}`, 'порядок изменён');
    await ui.waitFor(`document.querySelector('[data-testid=wizard-checks]')?.textContent.includes('все сутки закрыты')`, 'предпросмотр после перестановки');
    const mark = ui.mark();
    await ui.click($.button('Создать черновик'), 'создать черновик');
    const req = await ui.request(mark, 'POST', '/api/v1/duty/schedules');
    assert.equal(req.status, 201);
    scheduleId = (await ui.response(req)).id;
    await ui.waitFor(`location.pathname === '/duty' && !!document.querySelector('.duty-grid td.dg-half')`, 'сетка черновика');
    assert.match(await ui.text(`document.querySelector('[data-testid=duty-check-card]')`), /Все сутки закрыты/);
    assert.match(await ui.text(`document.querySelector('.duty-status')`), /Черновик/);
    // Версия 1 — сравнивать не с чем: график прошлого месяца не «прошлая версия».
    assert.equal(await ui.evaluate(`[...document.querySelectorAll('.duty-status button')].some((b) => b.textContent.includes('Что изменилось'))`), false);
  });

  it('сетка: Delete снимает ночь → пробел → «Подобрать замену» закрывает его; «д» даёт две дневные, Delete убирает', async () => {
    const night = cellSel(0, '.on.n');
    const date = await ui.evaluate(`${night}.dataset.testid.slice(5, 15)`);
    const ddmm = `${date.slice(8, 10)}.${date.slice(5, 7)}`;
    await ui.evaluate(`${night}.focus()`);
    let mark = ui.mark();
    await ui.press('Delete');
    await ui.request(mark, 'PUT', `/api/v1/duty/schedules/${scheduleId}/cells`);
    await ui.waitFor(`${issues}.textContent.includes('Нет смены «Ночь» на ${ddmm}')`, 'пробел в «Что исправить»');
    await ui.waitFor(`document.querySelector('[data-testid=duty-check-card]').classList.contains('bad')`, 'карточка проверки красная');
    await ui.click($.button('Подобрать замену', issues), 'подобрать замену');
    await ui.waitFor(`document.querySelectorAll('.duty-cand li').length > 0`, 'кандидаты');
    mark = ui.mark();
    await ui.click($.button('Поставить', `document.querySelector('.duty-cand')`), 'поставить');
    await ui.request(mark, 'PUT', `/api/v1/duty/schedules/${scheduleId}/cells`);
    await ui.waitFor(`!${issues}.textContent.includes('Нет смены «Ночь» на ${ddmm}')`, 'пробел закрыт');
    await ui.waitFor(`!!document.querySelector('td.dg-half.on.manual')`, 'ручная ячейка обведена');

    // Свободный у строки день (ни ночи, ни дня), где дневная смена уже у другого: «д» → две дневные. В дату у человека
    // одна смена — день, где у строки есть ночь, не годится: «д» заменил бы её.
    const empty = `[...document.querySelectorAll('td.dg-half.d[data-r="0"]:not(.on):not(.abs)')].find((td) => !document.querySelector('td.dg-half.on[data-r="0"][data-d="' + td.dataset.d + '"]') && document.querySelector('td.dg-half.on.d[data-d="' + td.dataset.d + '"]'))`;
    const day = await ui.evaluate(`${empty}.dataset.testid.slice(5, 15)`);
    await ui.evaluate(`${empty}.focus()`);
    mark = ui.mark();
    await ui.press('д');
    await ui.request(mark, 'PUT', `/api/v1/duty/schedules/${scheduleId}/cells`);
    await ui.waitFor(`${issues}.textContent.includes('Две и больше смены «День» ${day.slice(8, 10)}.${day.slice(5, 7)}')`, 'две дневные');
    mark = ui.mark();
    await ui.press('Delete');
    await ui.request(mark, 'PUT', `/api/v1/duty/schedules/${scheduleId}/cells`);
    await ui.waitFor(`!${issues}.textContent.includes('Две и больше смены')`, 'двойная снята');
  });

  it('статусы: отправить → утвердить со сканом → «Изменить график» → версия 2 заменяет 1, «Что изменилось»', async () => {
    await ui.click($.button('Отправить на утверждение', status), 'отправить');
    await ui.type(`document.querySelector('[aria-label="Комментарий к отправке"]')`, 'Проверено, пробелов нет');
    await ui.click($.button('Отправить', `document.querySelector('.modal')`), 'отправить в окне');
    await ui.waitFor(`${status}.textContent.includes('На утверждении')`, 'на утверждении');
    assert.equal(await ui.evaluate(`document.querySelectorAll('td.dg-half[tabindex]').length > 0 && !document.querySelector('.duty-grid.editable')`), true, 'правка закрыта');

    // На утверждении форма выгружается для подписи.
    for (const [kind, name] of [['form', 'График_SOC_2027-01_v1.xlsx'], ['analysis', 'Смены_SOC_2027-01_v1.xlsx']]) {
      const href = await ui.evaluate(`document.querySelector('[data-testid=export-${kind}]').getAttribute('href')`);
      const res = await ui.evaluate(`fetch(${JSON.stringify(href)}).then((r) => ({ status: r.status, cd: decodeURIComponent(r.headers.get('content-disposition') ?? '') }))`);
      assert.equal(res.status, 200, `выгрузка ${kind}`);
      assert.ok(res.cd.includes(name), `${kind}: ${res.cd}`);
    }
    await ui.click($.button('Отметить утверждённым', status), 'отметить утверждённым');
    await ui.setFiles('.modal input[type=file]', [tempFile('скан-графика.pdf', tinyPdf('Duty scan e2e'))]);
    await ui.waitFor(`document.querySelector('.modal')?.textContent.includes('скан-графика.pdf')`, 'скан загружен');
    await ui.click($.button('Утвердить', `document.querySelector('.modal')`), 'утвердить');
    await ui.waitFor(`${status}.textContent.includes('Утверждён') && ${status}.textContent.includes('Скан подписанного')`, 'утверждён со сканом');
    await ui.waitFor(`${status}.textContent.includes('Ознакомление: 0 из 4')`, 'ознакомление ждём');

    await ui.click($.button('Изменить график', status), 'изменить график');
    const mark = ui.mark();
    await ui.click($.button('Создать черновик', `document.querySelector('.modal')`), 'создать черновик версии 2');
    const req = await ui.request(mark, 'POST', '/revise');
    const v2 = await ui.response(req);
    const v1 = scheduleId;
    scheduleId = v2.id;
    await ui.waitFor(`${status}.textContent.includes('Черновик') && ${status}.textContent.includes('Версия 2')`, 'черновик версии 2');
    // Отпуск у первого дежурного в дату его последней ночи: смена снимается, пробел закрывает другой дежурный.
    const night = `[...document.querySelectorAll('td.dg-half.on.n[data-r="0"]')].pop()`;
    const date = await ui.evaluate(`${night}.dataset.testid.slice(5, 15)`);
    await ui.click($.button('Добавить отсутствие'), 'добавить отсутствие');
    for (const label of ['С даты', 'По дату']) {
      await ui.evaluate(`(() => { const el = document.querySelector('.modal [aria-label="${label}"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(date)});
        el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    }
    const m2 = ui.mark();
    await ui.click($.button('Отметить', `document.querySelector('.modal')`), 'отметить отсутствие');
    await ui.request(m2, 'POST', `/api/v1/duty/schedules/${scheduleId}/absences`);
    await ui.waitFor(`document.querySelector('td.dg-half.abs[data-r="0"]') && ${issues}.textContent.includes('Нет смены «Ночь»')`, 'отпуск снял ночь');
    await replaceFirstGap();
    await ui.waitFor(`!${issues}.textContent.includes('Нет смены')`, 'пробел закрыт в версии 2');
    await ui.click($.button('Отправить на утверждение', status), 'отправить версию 2');
    await ui.type(`document.querySelector('[aria-label="Комментарий к отправке"]')`, 'Замена по просьбе');
    await ui.click($.button('Отправить', `document.querySelector('.modal')`), 'отправить версию 2 в окне');
    await ui.waitFor(`${status}.textContent.includes('На утверждении')`, 'версия 2 на утверждении');
    await ui.click($.button('Отметить утверждённым', status), 'утвердить версию 2');
    await ui.click($.button('Утвердить', `document.querySelector('.modal')`), 'утвердить без скана');
    await ui.waitFor(`${status}.textContent.includes('Утверждён') && ${status}.textContent.includes('Скан подписанного графика не приложен')`, 'версия 2 утверждена без скана');
    await ui.click($.button('Что изменилось', status), 'что изменилось');
    await ui.waitFor(`document.querySelector('[data-testid=duty-diff]')?.textContent.includes('Отсутствие')`, 'разница версий: ночь → отсутствие');
    const old = await api('GET', `/api/v1/duty/schedules/${v1}`);
    assert.equal(old.status, 'superseded');
  });

  it('правка утверждённого без новой подписи: отпуск снят → «Что изменится» и причина → версия 3 действует сразу', async () => {
    const v2 = scheduleId;
    await ui.click($.button('Изменить график', status), 'изменить график');
    let mark = ui.mark();
    await ui.click($.button('Создать черновик', `document.querySelector('.modal')`), 'черновик версии 3');
    scheduleId = (await ui.response(await ui.request(mark, 'POST', '/revise'))).id;
    await ui.waitFor(`${status}.textContent.includes('Версия 3')`, 'черновик версии 3');
    mark = ui.mark();
    await ui.click($.button('Снять'), 'снять отсутствие');
    await ui.request(mark, 'POST', '/remove');
    await ui.waitFor(`!document.querySelector('td.dg-half.abs')`, 'отсутствия нет');
    await ui.click($.button('Применить без новой подписи', status), 'применить');
    const modal = `document.querySelector('.modal')`;
    await ui.waitFor(`${modal}.querySelectorAll('[data-testid=duty-diff] tbody tr').length === 1 && ${modal}.textContent.includes('Отсутствие')`, 'что изменится');
    assert.equal(await ui.evaluate(`${modal}.querySelector('.btn.primary').disabled`), true, 'без причины нельзя');
    await ui.type(`document.querySelector('[aria-label="Причина изменения"]')`, 'Отпуск перенесён');
    mark = ui.mark();
    await ui.click($.button('Применить', modal), 'применить в окне');
    assert.equal((await ui.request(mark, 'POST', '/amend')).status, 200);
    await ui.waitFor(`${status}.textContent.includes('Изменён без новой подписи') && ${status}.textContent.includes('Причина: Отпуск перенесён') && ${status}.textContent.includes('у версии 2')`, 'отметка и причина');
    assert.equal((await api('GET', `/api/v1/duty/schedules/${v2}`)).status, 'superseded');
    assert.equal((await api('GET', `/api/v1/duty/schedules/${scheduleId}`)).status, 'approved');
  });

  it('ознакомление: дежурный видит плашку и «Мои дежурства», «Ознакомлен» убирает плашку', async () => {
    const u = users[0];
    u.password = await loginAs(u.login, u.password);
    await ui.goto(`/duty?n=${++navSeq}`);
    // Открыт декабрь (сегодняшний месяц), а плашки — вверху раздела на любой вкладке: и декабрь (импортирован), и январь.
    const jan = `[...document.querySelectorAll('.duty-ack')].find((x) => x.textContent.includes('Ознакомьтесь с графиком на январь 2027 (версия 3)'))`;
    await ui.waitFor(`!!${jan} && [...document.querySelectorAll('.duty-ack')].some((x) => x.textContent.includes('на декабрь 2026'))`, 'плашки ознакомления');
    await ui.waitFor(`!!document.querySelector('section[aria-label="Мои дежурства"] li')`, 'мои дежурства');
    assert.equal(await ui.evaluate(`!!document.querySelector('.duty-status .ds-actions')`), false, 'у дежурного нет действий графика');
    await ui.click($.button('Ознакомлен', jan), 'ознакомлен с январём');
    await ui.waitFor(`!${jan} && document.querySelectorAll('.duty-ack').length === 1`, 'плашка января ушла');
    await ui.goto(`/duty?s=${scheduleId}&n=${++navSeq}`);
    await ui.waitFor(`document.querySelector('.ds-acks')?.textContent.includes('Ознакомление: 1 из 4')`, 'отметка в списке');
    await loginAs(LOGIN, PASSWORD);
  });

  it('настройки раздела: порог отдыха, шаблон ротации, смены SOC; полоса монитора выключается', async () => {
    await ui.goto(`/duty/settings?n=${++navSeq}`);
    await ui.waitFor(`!!document.querySelector('[aria-label="Порог отдыха, часов"]')`, 'правила');
    // Шаблон «Сутки через трое»: Н, Д, —, —, — .
    await ui.type(`document.querySelector('[aria-label="Название шаблона"]')`, 'Сутки через трое');
    const add = $.button('+ день', `document.querySelector('[aria-label="Шаблоны ротации"]')`);
    for (let i = 0; i < 5; i++) await ui.click(add, '+ день');
    await ui.click(`document.querySelector('[aria-label="День 1: отдых"]')`, 'день 1 → ночь');
    await ui.click(`document.querySelector('[aria-label="День 2: отдых"]')`, 'день 2 → ночь');
    await ui.click(`document.querySelector('[aria-label="День 2: Ночь"]')`, 'день 2 → день');
    let m = ui.mark();
    await ui.click($.button('Добавить шаблон'), 'добавить шаблон');
    assert.equal((await ui.request(m, 'POST', '/api/v1/duty/templates')).status, 201);
    await ui.waitFor(`[...document.querySelectorAll('.ds-templates li')].some((li) => li.textContent.includes('Сутки через трое') && li.textContent.includes('night · day · — · — · —'))`, 'шаблон в списке');
    // Полоса монитора — выключить и вернуть.
    await ui.click(`[...document.querySelectorAll('[aria-label="Правила"] .chk')].find((l) => l.textContent.includes('Полоса'))`, 'полоса монитора');
    m = ui.mark();
    await ui.click($.button('Сохранить правила'), 'сохранить правила');
    const saved = await ui.request(m, 'PUT', '/api/v1/duty/settings/rules');
    assert.equal(saved.status, 200);
    assert.equal((await ui.response(saved)).rules.monitor, false);
    await ui.goto(`/monitor?n=${++navSeq}`);
    await ui.waitFor(`!!document.querySelector('.mon-foot span')?.textContent`, 'монитор загружен');
    assert.equal(await ui.evaluate(`!!document.querySelector('[data-testid=monitor-duty]')`), false);
    await ui.goto(`/duty/settings?n=${++navSeq}`);
    await ui.waitFor(`!!document.querySelector('[aria-label="Правила"] .chk input')`, 'правила');
    await ui.click(`[...document.querySelectorAll('[aria-label="Правила"] .chk')].find((l) => l.textContent.includes('Полоса'))`, 'полоса монитора');
    m = ui.mark();
    await ui.click($.button('Сохранить правила'), 'сохранить правила');
    assert.equal((await ui.request(m, 'PUT', '/api/v1/duty/settings/rules')).status, 200);
    // «Смены SOC»: у ночной смены — 12 ч, ночных 8; время используемой смены не правится.
    await ui.waitFor(`[...document.querySelectorAll('.ds-shifts tbody tr')].some((r) => r.textContent.includes('Ночь') && r.textContent.includes('22:00–10:00'))`, 'смены');
    await ui.click(`[...document.querySelectorAll('.ds-shifts tbody tr')].find((r) => r.textContent.includes('22:00–10:00')).querySelector('button')`, 'изменить ночь');
    assert.equal(await ui.evaluate(`document.querySelector('[aria-label="Начало смены"]').disabled`), true);
    await ui.click($.button('Отмена', `document.querySelector('.ds-shift-form')`), 'отмена');
  });

  it('дашборд и монитор: «Дежурный SOC» — кто на смене или «Нет утверждённого графика на сегодня»', async () => {
    const line = /Нет утверждённого графика на сегодня| до \d\d:\d\d/;
    // С 1.16.0 стартовая страница — «Мой день»; дашборд — по своему адресу.
    await ui.goto(`/dashboard?n=${++navSeq}`);
    await ui.waitFor(`!!document.querySelector('[data-testid=duty-now-widget]')`, 'виджет на дашборде');
    assert.match(await ui.text(`document.querySelector('[data-testid=duty-now-widget]')`), line);
    await ui.goto(`/monitor?n=${++navSeq}`);
    await ui.waitFor(`!!document.querySelector('[data-testid=monitor-duty]')`, 'полоса на мониторе');
    assert.match(await ui.text(`document.querySelector('[data-testid=monitor-duty]')`), line);
    await ui.goto(`/duty?n=${++navSeq}`);
  });

  it('«По дням»: на каждый день ночь и день с дежурным', async () => {
    await ui.goto(`/duty?s=${scheduleId}&n=${++navSeq}`);
    await ui.waitFor(`!!document.querySelector('.duty-grid')`, 'график');
    await ui.click(`[...document.querySelectorAll('.seg button')].find((b) => b.textContent === 'По дням')`, 'по дням');
    await ui.waitFor(`document.querySelectorAll('.duty-days li').length > 0`, 'вид по дням');
    assert.deepEqual(await ui.evaluate(`[...document.querySelectorAll('.duty-days .dd-shift.bad')].map((x) => x.closest('li').querySelector('.dd-date').textContent + ': ' + x.textContent)`), []);
    await ui.click(`[...document.querySelectorAll('.seg button')].find((b) => b.textContent === 'Сетка')`, 'сетка');
  });
});
