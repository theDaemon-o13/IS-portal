// Скриншоты раздела «Дежурство SOC» (1.15.0, задание п. 13): сетка утверждённого графика текущего месяца, черновик
// следующего месяца с «Что исправить», «По дням», мастер, настройки раздела, «Дежурный SOC» на дашборде и мониторе.
// Обе темы, 1440 и 375 px. Не тест и не входит в полный прогон. Запуск на одноразовой базе:
//   npm run test:e2e -- e2e/duty.shot.mjs   (SHOTS_DIR — каталог, по умолчанию docs/design/duty/screens)
// Данные вымышленные: «Тестов А.», «Примеров Б.», «Образцов В.», «Пробный Г.», организация «ҶСП "Намуна"».
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, it } from 'node:test';
import { launchBrowser, sleep } from './browser.mjs';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5174';
const DIR = process.env.SHOTS_DIR ?? new URL('../../docs/design/duty/screens/', import.meta.url).pathname;
const LOGIN = process.env.E2E_LOGIN;
const PASSWORD = process.env.E2E_PASSWORD;
const RUN = `shot${Date.now().toString(36)}`;
const PEOPLE = ['Тестов Алексей Иванович', 'Примеров Борис Петрович', 'Образцов Виктор Сергеевич', 'Пробный Глеб Андреевич'];

let ui;
let nav = 0;
const ids = {};

async function api(method, path, body) {
  const res = await ui.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify(body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })})
    .then(async (r) => ({ status: r.status, text: await r.text() }))`);
  assert.ok(res.status >= 200 && res.status < 300, `${method} ${path} → ${res.status} ${res.text}`);
  return res.text ? JSON.parse(res.text) : null;
}
async function theme(name) {
  await ui.evaluate(`localStorage.setItem('ibportal.theme', ${JSON.stringify(name)}); document.documentElement.setAttribute('data-theme', ${JSON.stringify(name)})`);
  await sleep(400);
}
async function open(path, ready, what) {
  await ui.goto(`${path}${path.includes('?') ? '&' : '?'}n=${++nav}`);
  await ui.waitFor(ready, what);
  await sleep(700);
}
async function shot(name, th, width) {
  writeFileSync(join(DIR, `${name}-${th}-${width}.jpg`), await ui.screenshot('jpeg', 82));
}

/** График по мастеру: дежурные — вымышленные, отсутствия — по желанию. */
async function create(periodStart, absences = []) {
  const w = await api('GET', `/api/v1/duty/wizard?periodStart=${periodStart}`);
  const t = w.templates[0];
  return api('POST', '/api/v1/duty/schedules', {
    periodStart: w.periodStart, periodEnd: w.periodEnd, steps: t.steps, templateId: t.id,
    members: ids.users.map((u, k) => ({ userId: u, phase: null, formName: ['Тестов А', 'Примеров Б', 'Образцов В', 'Пробный Г'][k], formPosition: 'Мутахассиси навбатдор' })),
    absences, approverTitle: 'Раиси Раёсати ҶСП "Намуна"', approverName: 'Образцов В.', preparedByName: 'Пробный Г.',
  });
}

before(async () => {
  assert.ok(LOGIN && PASSWORD, 'Задайте E2E_LOGIN и E2E_PASSWORD');
  mkdirSync(DIR, { recursive: true });
  ui = await launchBrowser({ baseUrl: BASE });
  await ui.goto('/login');
  await ui.type(`document.querySelector('input[name=username]')`, LOGIN);
  await ui.type(`document.querySelector('input[name=password]')`, PASSWORD);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, 'вход');
  const roles = (await api('GET', '/api/v1/roles')).items;
  const sup = roles.find((r) => r.code === 'super_admin');
  const staff = roles.find((r) => r.code === 'ib_staff');
  if (!sup.permissions.includes('duty.manage')) await api('PUT', `/api/v1/roles/${sup.id}/permissions/duty.manage`, { granted: true });
  ids.users = [];
  for (const [i, fullName] of PEOPLE.entries()) {
    ids.users.push((await api('POST', '/api/v1/users', { login: `${RUN}.${i + 1}`, fullName, position: 'Дежурный SOC', roleIds: [staff.id] })).user.id);
  }
  // Текущий месяц — утверждён; следующий — черновик с отпуском (пробелы в «Что исправить»).
  const today = await ui.evaluate(`new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10)`);
  const cur = await create(`${today.slice(0, 8)}01`);
  const sent = await api('POST', `/api/v1/duty/schedules/${cur.id}/submit`, { version: cur.version, comment: '' });
  await api('POST', `/api/v1/duty/schedules/${cur.id}/approve`, { version: sent.version, approvedOn: today, scanFileId: null });
  ids.cur = cur.id;
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const kinds = (await api('GET', '/api/v1/catalogs/duty_absence_kinds/items')).items;
  const draft = await create(next, [{ userId: ids.users[1], dateFrom: `${next.slice(0, 8)}12`, dateTo: `${next.slice(0, 8)}16`, kindId: kinds[0].id, comment: '' }]);
  ids.draft = draft.id;
});

after(() => ui?.close());

it('замены в утверждённом графике: сетка, «По дням», окно, дашборд, монитор', async () => {
  const s = await api('GET', `/api/v1/duty/schedules/${ids.cur}`);
  const today = await ui.evaluate(`new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10)`);
  const slots = [today, `${today.slice(0, 8)}05`, `${today.slice(0, 8)}20`];
  for (const [i, date] of slots.entries()) {
    const shift = s.shifts.find((x) => x.code === (i === 1 ? 'night' : 'day'));
    const c = s.cells.find((x) => x.date === date && x.shiftId === shift.id);
    const { items } = await api('GET', `/api/v1/duty/schedules/${ids.cur}/substitutes?date=${date}&shiftId=${shift.id}&fromUserId=${c.userId}`);
    const r = await api('POST', `/api/v1/duty/schedules/${ids.cur}/substitutions`, {
      date, shiftId: shift.id, fromUserId: c.userId, toUserId: items[0].userId, comment: i === 0 ? 'по просьбе' : '', confirmShortRest: true,
    });
    if (i === 2) await api('POST', `/api/v1/duty/substitutions/${r.substitutions.find((x) => x.date === date).id}/cancel`, { reason: 'вышел сам' });
  }
  for (const [th, width] of [['light', 1440], ['dark', 1440], ['light', 375]]) {
    await ui.viewport(width, width < 500 ? 812 : 1000);
    await theme(th);
    await open(`/duty?s=${ids.cur}`, `!!document.querySelector('section[aria-label="Замены"] li')`, 'график с заменами');
    await ui.evaluate(`document.querySelector('.duty-sheet').scrollIntoView()`);
    await sleep(300);
    await shot('substitutions', th, width);
    await ui.click(`[...document.querySelectorAll('section[aria-label="Замены"] button')].find((b) => b.textContent === 'Поставить замену')`, 'окно замены');
    await ui.waitFor(`document.querySelectorAll('.duty-sub-who input').length > 0`, 'кандидаты');
    await sleep(300);
    await shot('substitute-dialog', th, width);
  }
  await ui.viewport(1440, 900);
  await theme('light');
  await open('/dashboard', `!!document.querySelector('[data-testid=duty-now-widget]')`, 'дашборд');
  await ui.evaluate(`document.querySelector('[data-testid=duty-now-widget]').scrollIntoView({ block: 'center' })`);
  await shot('substitutions-dashboard', 'light', 1440);
  await open('/monitor', `!!document.querySelector('[data-testid=monitor-duty]')`, 'монитор');
  await shot('substitutions-monitor', 'dark', 1440);
  await theme('light');
});

it('раздел «Дежурство SOC»: обе темы, 1440 и 375 px', async () => {
  for (const th of ['light', 'dark']) {
    for (const width of [1440, 375]) {
      await ui.viewport(width, width < 500 ? 812 : 1000);
      await theme(th);
      await open(`/duty?s=${ids.cur}`, `!!document.querySelector('.duty-grid td.dg-half, .dd-date')`, 'график');
      await shot('grid-approved', th, width);
      await open(`/duty?s=${ids.draft}`, `!!document.querySelector('section[aria-label="Что исправить"]')`, 'черновик');
      await shot('draft-issues', th, width);
      if (width > 500) {
        await ui.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'По дням')`, 'по дням');
        await sleep(500);
        await shot('by-days', th, width);
        await ui.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Сетка')`, 'сетка');
      }
      await open('/duty/new', `!!document.querySelector('[data-testid=wizard-checks]')`, 'мастер');
      await shot('wizard', th, width);
      await open('/duty/settings', `!!document.querySelector('.ds-templates li')`, 'настройки');
      await shot('settings', th, width);
      await open('/dashboard', `!!document.querySelector('[data-testid=duty-now-widget]')`, 'дашборд');
      await ui.evaluate(`document.querySelector('[data-testid=duty-now-widget]').closest('section')?.scrollIntoView({ block: 'center' })`);
      await sleep(400);
      await shot('dashboard-widget', th, width);
      await open('/monitor', `!!document.querySelector('[data-testid=monitor-duty]')`, 'монитор');
      await shot('monitor-band', th, width);
    }
  }
});

it('правка утверждённого без новой подписи: окно «Что изменится» и отметка на версии', async () => {
  const s = await api('GET', `/api/v1/duty/schedules/${ids.cur}`);
  let v = await api('POST', `/api/v1/duty/schedules/${ids.cur}/revise`, { version: s.version });
  const last = v.periodEnd;
  const cells = v.cells.filter((x) => x.date === last);
  v = await api('PUT', `/api/v1/duty/schedules/${v.id}/cells`, { date: last, userId: cells[0].userId, shiftId: cells[1].shiftId, version: v.version });
  v = await api('PUT', `/api/v1/duty/schedules/${v.id}/cells`, { date: last, userId: cells[1].userId, shiftId: cells[0].shiftId, version: v.version });
  for (const [th, width] of [['light', 1440], ['dark', 1440], ['light', 375]]) {
    await ui.viewport(width, width < 500 ? 812 : 1000);
    await theme(th);
    await open(`/duty?s=${v.id}`, `[...document.querySelectorAll('.duty-status button')].some((b) => b.textContent === 'Применить без новой подписи')`, 'черновик изменения');
    await ui.click(`[...document.querySelectorAll('.duty-status button')].find((b) => b.textContent === 'Применить без новой подписи')`, 'окно');
    await ui.waitFor(`document.querySelectorAll('.modal [data-testid=duty-diff] tbody tr').length > 0`, 'что изменится');
    await ui.type(`document.querySelector('[aria-label="Причина изменения"]')`, 'Обмен сменами по просьбе дежурных');
    await sleep(300);
    await shot('amend-dialog', th, width);
  }
  await api('POST', `/api/v1/duty/schedules/${v.id}/amend`, { version: v.version, reason: 'Обмен сменами по просьбе дежурных' });
  for (const [th, width] of [['light', 1440], ['light', 375]]) {
    await ui.viewport(width, width < 500 ? 812 : 1000);
    await theme(th);
    await open(`/duty?s=${v.id}`, `document.querySelector('.duty-status')?.textContent.includes('Изменён без новой подписи')`, 'отметка');
    await shot('amended', th, width);
  }
});
