// «Мой день» (1.16.0): стартовая страница сотрудника ИБ — мои задачи по сроку, кнопка процесса без комментария,
// задачи на моей проверке. Пользователи и задачи прогона вымышленные; после прогона задачи в архиве, пользователи отключены.
//
//   npm run test:e2e -- e2e/today.e2e.mjs
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { $, launchBrowser } from './browser.mjs';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const LOGIN = process.env.E2E_LOGIN;
const PASSWORD = process.env.E2E_PASSWORD;
const RUN = `E2E-${Date.now().toString(36)}`;
let ui;
let navSeq = 0;
let staff;
const tasks = [];

async function api(method, path, body) {
  const res = await ui.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify(body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })})
    .then(async (r) => ({ status: r.status, text: await r.text() }))`);
  assert.ok(res.status >= 200 && res.status < 300, `${method} ${path} → ${res.status} ${res.text}`);
  return res.text ? JSON.parse(res.text) : null;
}

async function loginAs(login, password) {
  if (!(await ui.evaluate(`location.origin.startsWith('http')`))) await ui.goto(`/login?n=${++navSeq}`);
  await ui.evaluate(`fetch('/api/v1/auth/logout', { method: 'POST' })`);
  await ui.goto(`/login?n=${++navSeq}`);
  await ui.type(`document.querySelector('input[name=username]')`, login);
  await ui.type(`document.querySelector('input[name=password]')`, password);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, `вход ${login}`);
  if (await ui.evaluate(`location.pathname === '/change-password'`)) {
    const next = `День-${RUN.slice(4)}-Zq9!`;
    await ui.type(`document.querySelector('input[autocomplete=current-password]')`, password);
    await ui.type(`document.querySelectorAll('input[autocomplete=new-password]')[0]`, next);
    await ui.type(`document.querySelectorAll('input[autocomplete=new-password]')[1]`, next);
    await ui.click($.button('Сменить пароль'));
    await ui.waitFor(`location.pathname !== '/change-password'`, `смена пароля ${login}`);
    return next;
  }
  return password;
}

const iso = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const row = (title) => `[...document.querySelectorAll('[data-testid=today-task]')].find((r) => r.textContent.includes(${JSON.stringify(title)}))`;

before(async () => {
  assert.ok(LOGIN && PASSWORD, 'Задайте E2E_LOGIN и E2E_PASSWORD (пользователь с ролью «Супер-администратор»)');
  ui = await launchBrowser({ baseUrl: BASE });
  await loginAs(LOGIN, PASSWORD);
  const roles = (await api('GET', '/api/v1/roles')).items;
  const s = await api('POST', '/api/v1/users', { login: `${RUN.toLowerCase()}.today`, fullName: `Иванов Иван ${RUN}`, roleIds: [roles.find((r) => r.code === 'ib_staff').id] });
  staff = { id: s.user.id, login: s.user.login, password: s.temporaryPassword };
  // Себя исполнителем ставит любой сотрудник ИБ: задачи создаёт он сам (у супер-администратора нет tasks.assign).
  staff.password = await loginAs(staff.login, staff.password);
  const cats = (await api('GET', '/api/v1/catalogs/task_categories/items')).items;
  const category = cats.find((c) => !c.systemKey) ?? cats[0];
  for (const [title, due] of [[`Просрочена ${RUN}`, iso(-3)], [`Без срока ${RUN}`, null]]) {
    tasks.push(await api('POST', '/api/v1/tasks', { title, categoryId: category.id, assigneeId: staff.id, ...(due ? { dueDate: due } : {}) }));
  }
});

after(async () => {
  if (!ui) return;
  await loginAs(LOGIN, PASSWORD).catch(() => undefined);
  for (const t0 of tasks) {
    const t = await api('GET', `/api/v1/tasks/${t0.id}`).catch(() => null);
    if (t && !t.archived) await api('POST', `/api/v1/tasks/${t0.id}/archive`, { version: t.version }).catch(() => undefined);
  }
  if (staff) {
    const cur = (await api('GET', `/api/v1/users?q=${encodeURIComponent(staff.login)}`).catch(() => ({ items: [] }))).items.find((x) => x.id === staff.id);
    if (cur?.isActive) await api('POST', `/api/v1/users/${staff.id}/disable`, { version: cur.version }).catch(() => undefined);
  }
  assert.deepEqual(ui.consoleErrors, [], 'ошибки JavaScript в странице');
  ui.close();
});

describe('«Мой день» (1.16.0)', () => {
  it('после входа сотрудник ИБ попадает на «Мой день», первый пункт меню', async () => {
    await ui.goto(`/?n=${++navSeq}`);
    await ui.waitFor(`location.pathname === '/today'`, 'стартовая страница');
    await ui.waitFor(`document.querySelector('h1')?.textContent === 'Мой день'`, 'заголовок');
    assert.equal(await ui.evaluate(`document.querySelector('.rail nav a')?.getAttribute('href')`), '/today', 'первый пункт меню');
    // Раздел 5 задания: четыре плитки «Требует внимания», справа — проверка, согласование, сроки уязвимостей, дежурный.
    assert.deepEqual(await ui.evaluate(`[...document.querySelectorAll('.today-kpis .l')].map((x) => x.textContent)`),
      ['Просрочено у меня', 'Срок сегодня', 'Жду моей проверки', 'Согласовать и ознакомиться']);
    for (const id of ['today-review', 'today-approve', 'today-vulns', 'today-duty']) {
      assert.ok(await ui.evaluate(`!!document.querySelector('.today-side [data-testid=${id}]')`), id);
    }
  });

  it('просроченная — в «Просрочено», число совпадает; «Взять в работу» — одним щелчком', async () => {
    const title = `Просрочена ${RUN}`;
    await ui.waitFor(`!!(${row(title)})?.closest('[data-testid=today-overdue]')`, 'задача в «Просрочено»');
    assert.equal(await ui.evaluate(`document.querySelector('[data-testid=today-kpi-overdue] .v')?.textContent`), '1', 'число просроченных');
    assert.ok(await ui.evaluate(`(${row(title)}).textContent.includes('просрочено')`), 'подпись срока');
    await ui.click(`[...(${row(title)}).querySelectorAll('button')].find((b) => b.textContent === 'Взять в работу')`, '«Взять в работу»');
    await ui.waitFor(`document.querySelector('.toast.on')?.textContent.includes('В работе')`, 'сообщение о переходе');
    await ui.waitFor(`(${row(title)})?.querySelector('.chip')?.textContent === 'В работе'`, 'статус обновился');
  });

  it('задача без срока — не в списке, только числом; строка открывает карточку', async () => {
    assert.equal(await ui.evaluate(`!!(${row(`Без срока ${RUN}`)})`), false, 'без срока не в списках');
    await ui.waitFor(`[...document.querySelectorAll('.today-body .hint')].some((p) => p.textContent.includes('без срока — 1'))`, 'число без срока');
    await ui.click(`(${row(`Просрочена ${RUN}`)}).querySelector('a.today-t')`, 'строка задачи');
    await ui.waitFor(`location.pathname === '/tasks' && new URLSearchParams(location.search).get('task') === ${JSON.stringify(tasks[0].id)}`, 'карточка задачи');
  });
});
