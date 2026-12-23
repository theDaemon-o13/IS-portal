// «Задачи» на объёме (1.16.0, задание п. 8 и раздел проверок «Все»): синтетика seed:demo (по умолчанию 20 000 задач,
// E2E_TASKS_N — другое число) в одноразовую базу прогона. Проверяется:
//   - числа: сумма колонок доски = числу на виде, total списка = тому же числу — для «Все», каждого быстрого вида
//     и источника; поиск находит задачу вне первой порции;
//   - время: ответ API доски и списка — до 500 мс, первая отрисовка доски и списка и смена фильтра — до 1 с.
// Vite отдаёт исходники без сборки, поэтому до замера страница прогревается одним заходом.
// После прогона синтетика скрыта (deleted_at, как мягкое удаление) — следующие файлы прогона её не видят.
//
//   npm run test:e2e -- e2e/tasks-volume.e2e.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { launchBrowser } from './browser.mjs';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const LOGIN = process.env.E2E_LOGIN;
const PASSWORD = process.env.E2E_PASSWORD;
const N = Number(process.env.E2E_TASKS_N ?? 20_000);
const API_MS = 500;
const RENDER_MS = 1000;
let ui;
let navSeq = 0;
const timings = [];

/** Код в backend под ролью приложения, только против одноразовой базы прогона. */
function backendTsx(code, env = {}) {
  assert.ok(process.env.E2E_DB_NAME?.endsWith('_e2e'), 'синтетика — только в одноразовую базу прогона');
  return new Promise((resolve, reject) => {
    const p = spawn('npx', ['tsx', '-e', code], {
      cwd: new URL('../../backend/', import.meta.url).pathname, env: { ...process.env, ...env }, stdio: ['ignore', 'inherit', 'inherit'],
    });
    p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`backend tsx: код ${c}`))));
  });
}

async function api(path) {
  const res = await ui.evaluate(`(async () => { const t0 = performance.now(); const r = await fetch(${JSON.stringify(path)});
    const text = await r.text(); return { status: r.status, ms: performance.now() - t0, text }; })()`);
  assert.equal(res.status, 200, `${path} → ${res.status} ${res.text.slice(0, 300)}`);
  return { ms: res.ms, json: JSON.parse(res.text) };
}

/** Время от перехода до условия на странице (мс). */
async function timeTo(path, cond, what) {
  const t0 = Date.now();
  await ui.goto(path);
  await ui.waitFor(cond, what, 15_000);
  return Date.now() - t0;
}

before(async () => {
  assert.ok(LOGIN && PASSWORD, 'Задайте E2E_LOGIN и E2E_PASSWORD (пользователь с ролью «Супер-администратор»)');
  await backendTsx(`import('./scripts/e2e-db.ts').then(async (m) => {
    const { createPrisma } = await import('./src/lib/db.ts');
    const { seedSyntheticTasks } = await import('./scripts/seed-demo-tasks.ts');
    const prisma = createPrisma(m.e2eDbConfig().appUrl);
    try { await seedSyntheticTasks(prisma, ${N}); } finally { await prisma.$disconnect(); }
  })`);
  ui = await launchBrowser({ baseUrl: BASE });
  await ui.goto('/login');
  await ui.type(`document.querySelector('input[name=username]')`, LOGIN);
  await ui.type(`document.querySelector('input[name=password]')`, PASSWORD);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, 'вход');
});

after(async () => {
  if (timings.length) process.stdout.write(`\nЗамеры на ${N} задачах:\n${timings.map(([k, v]) => `  ${k.padEnd(46)} ${String(Math.round(v)).padStart(5)} мс`).join('\n')}\n`);
  ui?.close();
  await backendTsx(`import('./scripts/e2e-db.ts').then(async (m) => {
    const { Client } = await import('pg');
    const c = new Client({ connectionString: m.e2eDbConfig().appUrl });
    await c.connect();
    const regs = "SELECT id FROM registers WHERE name LIKE 'Синтетика · Сервис %'";
    await c.query(\`UPDATE tasks SET deleted_at = now() WHERE deleted_at IS NULL AND (record_id IN (SELECT id FROM register_records WHERE register_id IN (\${regs})) OR title LIKE '% · синтетика %')\`);
    await c.query(\`UPDATE task_chains SET deleted_at = now() WHERE kind = 'system' AND source_type = 'register' AND source_id IN (\${regs}) AND deleted_at IS NULL\`);
    await c.query("UPDATE registers SET deleted_at = now() WHERE name LIKE 'Синтетика · Сервис %' AND deleted_at IS NULL");
    await c.end();
  })`).catch((e) => process.stderr.write(`уборка синтетики: ${e.message}\n`));
});

describe(`«Задачи» на ${N} задачах`, () => {
  it('сумма колонок = числу вида, total списка = тому же числу: «Все», быстрые виды, источник; ответы API до 500 мс', async () => {
    // Доска по умолчанию — «Выполнено» за период (tasks.board, 30 дн); со всеми выполненными — вся синтетика.
    const whole = await api('/api/v1/tasks/board?archived=false&group=true&done=all');
    assert.ok(whole.json.views.all >= N, `«Все» со всеми выполненными не меньше синтетики: ${whole.json.views.all}`);
    timings.push(['API доска «Все», все выполненные', whole.ms]);
    const all = await api('/api/v1/tasks/board?archived=false&group=true');
    assert.ok(all.json.views.all < whole.json.views.all, 'период «Выполнено» отсекает старые выполненные');
    timings.push(['API доска «Все»', all.ms]);
    const cases = [['Все', ''], ...['mine', 'unassigned', 'overdue', 'review'].map((v) => [v, `&view=${v}`])];
    const src = all.json.categories.sort((a, b) => b.count - a.count)[0];
    cases.push([`источник ${src.categoryId.slice(0, 8)}`, `&sources=${src.categoryId}`]);
    // Разделы (1.18.0): их условие — подзапросами по реестрам и письмам.
    for (const sc of ['work', 'modules', 'vulns', 'registers']) cases.push([`раздел ${sc}`, `&scope=${sc}`]);
    for (const [name, qs] of cases) {
      const b = await api(`/api/v1/tasks/board?archived=false&group=true${qs}`);
      const sum = b.json.columns.reduce((s, c) => s + c.total, 0);
      const viewKey = qs.startsWith('&view=') ? qs.slice(6) : 'all';
      assert.equal(sum, b.json.views[viewKey], `доска «${name}»: сумма колонок = числу вида`);
      const l = await api(`/api/v1/tasks/list?archived=false&group=true${qs}&done=period&limit=50`);
      assert.equal(l.json.total, b.json.views[viewKey], `список «${name}» с тем же периодом «Выполнено» = числу вида`);
      timings.push([`API доска «${name}»`, b.ms], [`API список «${name}»`, l.ms]);
      assert.ok(b.ms < API_MS, `доска «${name}»: ${Math.round(b.ms)} мс`);
      assert.ok(l.ms < API_MS, `список «${name}»: ${Math.round(l.ms)} мс`);
    }
    // Карточки системных цепочек считают все задачи колонки, а не только порцию.
    for (const c of all.json.columns) {
      const inChains = c.systemChains.reduce((s, x) => s + x.count, 0);
      assert.ok(inChains + c.items.length <= c.total, 'карточки цепочек и порция не больше колонки');
    }
    // Поиск находит задачу вне первой порции: самая старая ручная синтетика.
    const far = await api(`/api/v1/tasks/list?archived=false&q=${encodeURIComponent('синтетика 1 ')}&limit=50`);
    assert.ok(far.json.total >= 1, 'поиск по номеру синтетики');
  });

  it('первая отрисовка доски и списка и смена фильтра — до 1 с', async () => {
    // Прогрев: модули Vite и шрифты.
    await timeTo(`/tasks?scope=all&mode=board&n=${++navSeq}`, `document.querySelectorAll('.board .col .col-h').length >= 5`, 'доска (прогрев)');
    await timeTo(`/tasks?scope=all&mode=list&n=${++navSeq}`, `document.querySelectorAll('[data-testid=task-list] tbody tr[data-task]').length >= 50`, 'список (прогрев)');

    const board = await timeTo(`/tasks?scope=all&mode=board&n=${++navSeq}`,
      `document.querySelectorAll('.board .col .col-h').length >= 5 && document.querySelectorAll('.board article.card, .lane-auto .sys-chain, .lane-auto [data-chain]').length > 0`, 'доска «Все»');
    const list = await timeTo(`/tasks?scope=all&mode=list&n=${++navSeq}`, `document.querySelectorAll('[data-testid=task-list] tbody tr[data-task]').length >= 50`, 'список «Все»');
    const was = await ui.evaluate(`document.querySelector('[data-testid=list-count]').textContent`);
    const t0 = Date.now();
    await ui.click(`document.querySelector('.qviews button[data-view=overdue]')`, '«Просроченные»');
    await ui.waitFor(`document.querySelector('[data-testid=list-count]')?.textContent !== ${JSON.stringify(was)} && document.querySelectorAll('[data-testid=task-list] tbody tr[data-task]').length > 0`, 'список «Просроченные»', 15_000);
    const filter = Date.now() - t0;
    timings.push(['отрисовка доски «Все»', board], ['отрисовка списка «Все»', list], ['смена фильтра в списке', filter]);
    assert.ok(board < RENDER_MS, `доска: ${board} мс`);
    assert.ok(list < RENDER_MS, `список: ${list} мс`);
    assert.ok(filter < RENDER_MS, `фильтр: ${filter} мс`);
  });
});
