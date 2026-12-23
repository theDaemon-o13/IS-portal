// Скриншоты экранов «Дизайн v2» (1.16.0, задание, раздел 12): обе темы, 1440 и 375 px, для проверки глазами.
// Не тест сравнения и не входит в полный прогон (не *.e2e.mjs). Запуск: npm run test:e2e -- e2e/screens.shot.mjs
// SHOTS=dashboard,tasks — только эти экраны; SHOTS_DIR — каталог (по умолчанию docs/design/v2/screens).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, it } from 'node:test';
import { launchBrowser, sleep } from './browser.mjs';
import { grantReports } from './reports-kit.mjs';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5174';
const DIR = process.env.SHOTS_DIR ?? new URL('../../docs/design/v2/screens/', import.meta.url).pathname;
const ONLY = (process.env.SHOTS ?? '').split(',').filter(Boolean);
const SCREENS = [
  ['today', '/today'],
  ['dashboard', '/dashboard'],
  ['tasks', '/tasks?mode=list'],
  ['tasks-board', '/tasks?mode=board'],
  // Карточка задачи (п. 6.5): первая вымышленная задача, id подставляется после создания.
  ['tasks-card', '/tasks?mode=list&task=FIRST'],
  // 1.18.0: разделы задач, «Инциденты», «Реестр рисков», «Отчёты».
  ['tasks-modules', '/tasks?scope=modules'],
  ['vulns-tasks', '/vulns/tasks'],
  ['vulns-automations', '/vulns/automations'],
  ['incidents', '/incidents'],
  ['incidents-card', '/incidents?record=RECORD'],
  ['risks', '/risks'],
  ['risks-tasks', '/risks/tasks'],
  ['reports', '/reports'],
  ['reports-card', '/reports?report=REPORT'],
  ['reports-tasks', '/reports/tasks'],
  ['registers', '/registers'],
  ['vulns', '/vulns'],
  ['assets', '/assets'],
  ['documents', '/documents/work'],
  ['documents-approved', '/documents/approved'],
  ['evidence', '/evidence'],
  ['awareness', '/awareness/letters'],
  ['assessment', '/assessment'],
  ['settings', '/settings/catalogs'],
  ['users', '/settings/users'],
  ['profile', '/profile'],
  ['search', '/search?q=пароль'],
  ['not-found', '/no-such-page'],
  ['monitor', '/monitor'],
].filter(([name]) => !ONLY.length || ONLY.includes(name));

let ui;
before(async () => {
  ui = await launchBrowser({ baseUrl: BASE });
  mkdirSync(DIR, { recursive: true });
});
after(async () => ui?.close());

async function shot(name, theme, width) {
  const height = width < 500 ? 812 : 1000;
  await ui.viewport(width, height);
  // Тема — кнопкой переключателя (как пользователь); без переключателя на странице — атрибутом.
  const title = theme === 'light' ? 'Белая тема' : 'Чёрная тема';
  await ui.evaluate(`(() => { const b = document.querySelector('.seg-top button[title=${JSON.stringify(title).replace(/"/g, '\\"')}]');
    if (b) b.click(); else { localStorage.setItem('ibportal.theme', ${JSON.stringify(theme)}); document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); } })()`);
  await sleep(1300);
  writeFileSync(join(DIR, `${name}-${theme}-${width}.jpg`), await ui.screenshot('jpeg', 82));
  const over = await ui.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  if (over > 1) process.stderr.write(`[shot] ${name} ${theme} ${width}: горизонтальная прокрутка ${over}\n`);
}

it('скриншоты экранов в обеих темах и на 375 px', async () => {
  // Вход — сначала скриншот формы.
  await ui.goto('/login');
  await ui.waitFor(`!!document.querySelector('input[name=username]')`, 'форма входа');
  if (!ONLY.length || ONLY.includes('login')) for (const t of ['light', 'dark']) await shot('login', t, 1440);
  await ui.type(`document.querySelector('input[name=username]')`, process.env.E2E_LOGIN);
  await ui.type(`document.querySelector('input[name=password]')`, process.env.E2E_PASSWORD);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, 'вход');
  let firstTask = null;
  // Вымышленные задачи для «Задач» (на одноразовой базе e2e пусто): свои, без исполнителя, просроченные.
  if (SCREENS.some(([n]) => n.startsWith('tasks'))) {
    const me = await ui.evaluate(`fetch('/api/v1/auth/me').then((r) => r.json()).then((j) => j.user.id)`);
    const cat = await ui.evaluate(`fetch('/api/v1/catalogs/task_categories/items').then((r) => r.json()).then((j) => (j.items.find((c) => !c.systemKey) ?? j.items[0]).id)`);
    const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const demo = [
      ['Обновить пакет openssl на хостах группы «Сервис А» (CVE-2099-10001)', me, day(-3)],
      ['Проверить права в АБС после увольнения Иванова И.', me, day(0)],
      ['Согласовать исключение для правила DLP «Отдел Б»', me, day(4)],
      ['Разобрать письмо: подозрительная рассылка «Счёт на оплату»', null, day(1)],
      ['Пересмотреть доступ подрядчика к тестовому стенду', null, day(-1)],
      ['Подготовить отчёт по уязвимостям за месяц', me, day(9)],
      ['Закрыть CVE-2099-10002 на сервере приложений', null, null],
    ];
    for (const [title, assigneeId, dueDate] of demo) {
      const body = JSON.stringify({ title, categoryId: cat, assigneeId, dueDate });
      const id = await ui.evaluate(`fetch('/api/v1/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(body)} }).then((r) => r.json()).then((j) => j.id)`);
      firstTask ??= id;
    }
  }
  let report = null;
  if (SCREENS.some(([n]) => n.startsWith('reports'))) {
    const call = (method, path, body) => ui.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })}).then((r) => r.json())`);
    await grantReports(ui);
    const letter = { subject: 'О направлении отчёта', to: 'Проверяющей организации', number: 'И-15', on: '2026-10-05', body: 'Направляем отчёт за период.\nПриложение: на 3 листах.' };
    await call('POST', '/api/v1/reports', { type: 'quarterly', title: 'Квартальный отчёт за 3 квартал 2026', periodStart: '2026-07-01', periodEnd: '2026-09-30', summary: 'Итоги квартала' });
    await call('POST', '/api/v1/reports', { type: 'risk', title: 'Отчёт по рискам за октябрь', periodStart: '2026-10-01', periodEnd: '2026-10-31' });
    report = (await call('POST', '/api/v1/reports', { type: 'audit', title: 'Проверка парольной защиты', periodStart: '2026-09-01', periodEnd: '2026-09-30', summary: 'Проверены учётные записи тестовых систем.\nЗамечаний нет.', letter })).id;
  }
  // Вымышленные записи реестров (1.18.1): список, значения по типу поля; сроки — вокруг сегодняшнего дня.
  let record = null;
  if (SCREENS.some(([n]) => /^(incidents|risks|registers|dashboard|monitor)/.test(n))) {
    record = await ui.evaluate(`(async () => {
      const api = (m, p, b) => fetch('/api/v1' + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json());
      const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
      const names = ['Фишинговое письмо «Счёт на оплату»', 'Вход в тестовый стенд с чужой учётной записи', 'Потеря носителя с пропуском', 'Сканирование портов внешнего адреса', 'Вредоносное вложение у подрядчика', 'Отключённая защита на рабочей станции WS-014', 'Публикация пароля в общем чате', 'Подбор пароля к почте'];
      let first = null;
      for (const r of (await api('GET', '/registers')).items.filter((x) => ['incidents', 'risks'].includes(x.systemKey))) {
        const reg = await api('GET', '/registers/' + r.id);
        for (let i = 0; i < names.length * 5; i++) {
          const values = {};
          for (const f of reg.fields.filter((x) => !x.archived && !x.managed)) {
            const o = (f.options ?? []).filter((x) => !x.archived);
            if (f.isTitle) values[f.id] = names[i % names.length];
            else if (['select', 'catalog'].includes(f.type) && o.length) values[f.id] = o[(i * 3 + f.label.length) % o.length].id;
            else if (f.type === 'date') values[f.id] = day(f.analyticsRole === 'deadline' ? (i * 5) % 40 - 8 : -((i * 9) % 80));
            else if (f.type === 'number') values[f.id] = (i * 7) % 5 + 1;
            else if (f.type === 'text') values[f.id] = 'Пример для проверки вида, ' + (i + 1);
          }
          const made = await api('POST', '/registers/' + r.id + '/records', { values });
          if (!made.id) throw new Error(JSON.stringify(made));
          if (r.systemKey === 'incidents') first ??= made.id;
        }
      }
      return first;
    })()`);
  }
  for (const [name, path] of SCREENS) {
    await ui.viewport(1440, 1000);
    await ui.goto(path.replace('FIRST', firstTask ?? '').replace('REPORT', report ?? '').replace('RECORD', record ?? ''));
    await sleep(1500);
    for (const t of ['light', 'dark']) await shot(name, t, 1440);
    for (const t of ['light', 'dark']) await shot(name, t, 375);
  }
});
