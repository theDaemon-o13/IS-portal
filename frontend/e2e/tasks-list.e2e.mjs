// «Задачи» 1.16.0, список: быстрые виды с числами с сервера, фильтры в адресе (перезагрузка не сбрасывает),
// массовые действия с итогом и «Отменить», клавиатура J/X/Esc, сохранённый вид. Сотрудник и задачи вымышленные;
// после прогона задачи в архиве, сотрудник отключён.
//
//   npm run test:e2e -- e2e/tasks-list.e2e.mjs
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
const tasks = {};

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
    const next = `Список-${RUN.slice(4)}-Zq9!`;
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
const rows = `[...document.querySelectorAll('[data-testid=task-list] tbody tr[data-task]')]`;
const row = (title) => `${rows}.find((r) => r.querySelector('.tl-title')?.textContent === ${JSON.stringify(`${RUN} ${title}`)})`;
const viewBtn = (key) => `document.querySelector('.qviews button[data-view=${key}]')`;
const viewCount = (key) => `${viewBtn(key)}?.querySelector('.count')?.textContent`;
const openList = (query = '') => ui.goto(`/tasks?mode=list&q=${encodeURIComponent(RUN)}&n=${++navSeq}${query}`);

before(async () => {
  assert.ok(LOGIN && PASSWORD, 'Задайте E2E_LOGIN и E2E_PASSWORD (пользователь с ролью «Супер-администратор»)');
  ui = await launchBrowser({ baseUrl: BASE });
  await loginAs(LOGIN, PASSWORD);
  const roles = (await api('GET', '/api/v1/roles')).items;
  const s = await api('POST', '/api/v1/users', { login: `${RUN.toLowerCase()}.list`, fullName: `Иванов Список ${RUN}`, roleIds: [roles.find((r) => r.code === 'ib_staff').id] });
  staff = { id: s.user.id, login: s.user.login, password: s.temporaryPassword };
  staff.password = await loginAs(staff.login, staff.password);
  const cats = (await api('GET', '/api/v1/catalogs/task_categories/items')).items;
  const categoryId = (cats.find((c) => !c.systemKey) ?? cats[0]).id;
  for (const [key, extra] of [['А1', { assigneeId: staff.id, dueDate: iso(-2) }], ['А2', { assigneeId: staff.id, dueDate: iso(-1) }], ['Б1', {}], ['Б2', {}]]) {
    tasks[key] = await api('POST', '/api/v1/tasks', { title: `${RUN} ${key}`, categoryId, ...extra });
  }
});

after(async () => {
  if (!ui) return;
  for (const t0 of Object.values(tasks)) {
    const t = await api('GET', `/api/v1/tasks/${t0.id}`).catch(() => null);
    if (t && !t.archived) await api('POST', `/api/v1/tasks/${t0.id}/archive`, { version: t.version }).catch(() => undefined);
  }
  await loginAs(LOGIN, PASSWORD).catch(() => undefined);
  if (staff) {
    const cur = (await api('GET', `/api/v1/users?q=${encodeURIComponent(staff.login)}`).catch(() => ({ items: [] }))).items.find((x) => x.id === staff.id);
    if (cur?.isActive) await api('POST', `/api/v1/users/${staff.id}/disable`, { version: cur.version }).catch(() => undefined);
  }
  assert.deepEqual(ui.consoleErrors, [], 'ошибки JavaScript в странице');
  ui.close();
});

describe('«Задачи» — список (1.16.0)', () => {
  it('быстрые виды: числа с сервера; вид в адресе, перезагрузка не сбрасывает', async () => {
    await openList();
    await ui.waitFor(`${rows}.length === 4`, 'четыре задачи прогона');
    // Числа видов — с сервера по тому же поиску (метка прогона): все, мои, без исполнителя, просроченные, жду проверки.
    await ui.waitFor(`${viewCount('all')} === '4'`, 'число «Все»');
    const counts = [];
    for (const k of ['all', 'mine', 'unassigned', 'overdue', 'review']) counts.push(await ui.evaluate(viewCount(k)));
    assert.deepEqual(counts, ['4', '2', '2', '2', '0']);
    await ui.click(viewBtn('mine'), '«Мои»');
    await ui.waitFor(`/[?&]v=mine/.test(location.search) && ${rows}.length === 2`, 'две мои');
    await ui.goto(`/tasks?${await ui.evaluate('location.search.slice(1)')}`);
    await ui.waitFor(`${viewBtn('mine')}?.getAttribute('aria-pressed') === 'true' && ${rows}.length === 2`, 'вид сохранился после перезагрузки');
    // Просроченные — красным «просрочено · …» в столбце «Срок».
    assert.ok(await ui.evaluate(`${row('А1')}.querySelector('.tl-due').classList.contains('late')`), 'просрочка выделена');
    await ui.click(viewBtn('all'), '«Все»');
    await ui.waitFor(`${rows}.length === 4`, 'снова все');
  });

  it('массовое «Взять себе»: подтверждение, итог с причинами, применено только допустимое', async () => {
    await openList();
    await ui.waitFor(`${rows}.length === 4`, 'список');
    await ui.click(`document.querySelector('[data-testid=task-list] thead input[type=checkbox]')`, 'выбрать страницу');
    await ui.waitFor(`document.querySelector('.tl-bulk b')?.textContent === 'Выбрано: 4'`, 'панель действий');
    await ui.click($.button('Взять себе', `document.querySelector('.tl-bulk')`), '«Взять себе»');
    await ui.waitFor(`!!document.querySelector('[aria-labelledby=bulk-title]')`, 'окно подтверждения');
    assert.match(await ui.text(`document.querySelector('#bulk-title')`), /изменить 4 задач/);
    const m = ui.mark();
    await ui.click($.button('Изменить 4'), 'применить');
    const r = await ui.request(m, 'POST', '/api/v1/tasks/bulk/take');
    assert.equal(r.status, 200, r.body);
    assert.equal(r.json.items.length, 4, 'уходят все выбранные');
    const res = await ui.response(r);
    assert.equal(res.done, 2, 'взяты две без исполнителя');
    assert.equal(res.failed, 2, 'свои — «уже назначена»');
    await ui.waitFor(`document.querySelectorAll('[data-testid=bulk-failures] li').length === 2`, 'итог: две не изменены с причиной');
    await ui.click($.button('Понятно'));
    await ui.waitFor(`${row('Б1')}?.querySelector('.tl-name')?.textContent === ${JSON.stringify(`Иванов Список ${RUN}`)}`, 'взятые — мои');
  });

  it('клавиатура: J — по строкам, X — выбрать, Esc — снять выбор; «Срок…» и «Отменить»', async () => {
    await openList();
    await ui.waitFor(`${rows}.length === 4`, 'список');
    await ui.press('j');
    await ui.waitFor(`document.activeElement?.matches('tr[data-task]')`, 'строка в фокусе');
    await ui.press('x');
    await ui.waitFor(`document.querySelector('.tl-bulk b')?.textContent === 'Выбрано: 1'`, 'выбрана одна');
    await ui.press('Escape');
    await ui.waitFor(`!document.querySelector('.tl-bulk')`, 'выбор снят');

    for (const k of ['А1', 'А2']) await ui.click(`${row(k)}.querySelector('input[type=checkbox]')`, k);
    await ui.click($.button('Срок…', `document.querySelector('.tl-bulk')`), '«Срок…»');
    await ui.type(`document.querySelector('input[aria-label="Новый срок"]')`, iso(10).split('-').reverse().join('.'));
    await ui.evaluate(`(() => { const i = document.querySelector('input[aria-label="Новый срок"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(iso(10))}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await ui.click($.button('Изменить 2'));
    await ui.waitFor(`document.querySelector('.toast.on')?.textContent.includes('Срок изменён: 2 из 2')`, 'сообщение с итогом');
    assert.equal((await api('GET', `/api/v1/tasks/${tasks['А1'].id}`)).dueDate, iso(10));
    await ui.click(`document.querySelector('.toast.on .toast-undo')`, '«Отменить»');
    await ui.waitFor(`document.querySelector('.toast.on')?.textContent.includes('Срок изменён: 1 из 1')`, 'отмена применена');
    await ui.waitFor(`${row('А1')}?.querySelector('.tl-due')?.classList.contains('late')`, 'срок А1 вернулся');
    assert.equal((await api('GET', `/api/v1/tasks/${tasks['А1'].id}`)).dueDate, iso(-2));
    assert.equal((await api('GET', `/api/v1/tasks/${tasks['А2'].id}`)).dueDate, iso(-1));
  });

  it('«Сохранить как вид» → «Виды»: вид возвращает фильтры', async () => {
    await openList('&v=overdue');
    await ui.waitFor(`${rows}.length === 2`, 'просроченные');
    await ui.click($.button('Сохранить как вид'));
    await ui.type(`document.querySelector('input[aria-label="Название вида"]')`, 'Мои просроченные');
    await ui.click($.button('Сохранить', `document.querySelector('[aria-labelledby=sv-title]')`));
    await ui.waitFor(`document.querySelector('.toast.on')?.textContent === 'Вид «Мои просроченные» сохранён'`, 'вид сохранён');
    await ui.goto(`/tasks?mode=list&n=${++navSeq}`);
    await ui.click(`document.querySelector('[data-testid=f-views]')`, '«Виды»');
    await ui.click(`[...document.querySelectorAll('.fpop-view .opt')].find((b) => b.textContent.includes('Мои просроченные'))`, 'вид');
    await ui.waitFor(`/[?&]v=overdue/.test(location.search) && location.search.includes(${JSON.stringify(encodeURIComponent(RUN))}) && ${rows}.length === 2`, 'фильтры вида применены');
  });
});
