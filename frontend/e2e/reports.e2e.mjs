// 1.18.0: «Отчёты» (черновик → файл → готов → исправление, доступ поимённо, отказ писем), «Инциденты» и «Реестр рисков»
// вместо пунктов «Конструктора», разделы «Задач». Данные вымышленные.
//   npm run test:e2e -- e2e/reports.e2e.mjs
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { $, launchBrowser } from './browser.mjs';
import { tempFile, tinyPdf } from './files.mjs';
import { grantReports } from './reports-kit.mjs';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const RUN = `E2E-${Date.now().toString(36)}`;
const LOGIN = process.env.E2E_LOGIN;
const PASSWORD = process.env.E2E_PASSWORD;
const made = [];
let ui;
let seq = 0;
let reader;

async function call(method, path, body) {
  const r = await ui.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify(body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })}).then(async (x) => ({ status: x.status, text: await x.text() }))`);
  return { status: r.status, body: r.text ? JSON.parse(r.text) : null };
}
async function api(method, path, body) {
  const r = await call(method, path, body);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function loginAs(login, password) {
  await api('POST', '/api/v1/auth/logout').catch(() => undefined);
  await ui.goto(`/login?n=${++seq}`);
  await ui.type(`document.querySelector('input[name=username]')`, login);
  await ui.type(`document.querySelector('input[name=password]')`, password);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, `вход ${login}`);
  if (await ui.evaluate(`location.pathname === '/change-password'`)) {
    const next = `Адм-${RUN.slice(4)}-Zq9!`;
    await ui.type(`document.querySelector('input[autocomplete=current-password]')`, password);
    await ui.type(`document.querySelectorAll('input[autocomplete=new-password]')[0]`, next);
    await ui.type(`document.querySelectorAll('input[autocomplete=new-password]')[1]`, next);
    await ui.click($.button('Сменить пароль'));
    await ui.waitFor(`location.pathname !== '/change-password'`, `смена пароля ${login}`);
    return next;
  }
  return password;
}

async function newUser(suffix, fullName, roleCodes) {
  const roles = (await api('GET', '/api/v1/roles')).items;
  const r = await api('POST', '/api/v1/users', { login: `${RUN.toLowerCase()}.${suffix}`, fullName, roleIds: roleCodes.map((c) => roles.find((x) => x.code === c).id) });
  const u = { id: r.user.id, login: r.user.login, password: r.temporaryPassword, fullName };
  made.push(u);
  return u;
}
const card = `document.querySelector('[data-testid=report-card]')`;
const dialog = `document.querySelector('[role=dialog].rep-form')`;
const go = async (path, ready, what) => { await ui.goto(`${path}${path.includes('?') ? '&' : '?'}n=${++seq}`); await ui.waitFor(ready, what); };
const idInUrl = () => ui.evaluate(`new URLSearchParams(location.search).get('report')`);

before(async () => {
  assert.ok(LOGIN && PASSWORD, 'Задайте E2E_LOGIN и E2E_PASSWORD');
  ui = await launchBrowser({ baseUrl: BASE });
  await loginAs(LOGIN, PASSWORD);
  await grantReports(ui);
  reader = await newUser('rep', `Читателев Ч.Ч. ${RUN}`, ['ib_staff']);
  reader.password = await loginAs(reader.login, reader.password);
  await loginAs(LOGIN, PASSWORD);
});

after(async () => {
  if (!ui) return;
  try {
    await loginAs(LOGIN, PASSWORD).catch(() => undefined);
    for (const u of made) {
      const cur = (await api('GET', `/api/v1/users?q=${encodeURIComponent(u.login)}`).catch(() => ({ items: [] }))).items.find((x) => x.id === u.id);
      if (cur?.isActive) await api('POST', `/api/v1/users/${u.id}/disable`, { version: cur.version }).catch(() => undefined);
    }
    assert.deepEqual(ui.consoleErrors.filter((e) => !/40[0349]/.test(e)), [], 'ошибки JavaScript в странице');
  } finally {
    ui.close();
  }
});

describe('«Отчёты» (1.18.0)', () => {
  const title = `${RUN} Проверка доступа`;
  let auditId;

  it('создать отчёт аудита, письмо файлом — отказ, PDF приложен, без файла не «готов», «Отчёт готов» замораживает', async () => {
    await go('/reports?type=audit', `!!${$.button('+ Отчёт')}`, 'раздел «Отчёты»');
    await ui.click($.button('+ Отчёт'));
    await ui.waitFor(`!!${$.field('Название', dialog)}`, 'форма отчёта');
    await ui.type($.field('Название', dialog), title);
    assert.equal(await ui.evaluate(`${dialog}.textContent.includes('Письмо') || !!${$.field('Тема', dialog)}`), false, '«Письма» в форме нет');
    await ui.click($.button('Создать черновик', dialog));
    await ui.waitFor(`${card}?.textContent.includes(${JSON.stringify(title)})`, 'карточка черновика');
    auditId = await idInUrl();
    assert.equal(await ui.evaluate(`!!${card}.querySelector('[data-testid=report-letter]')`), false, 'пустого «Письма» в карточке нет');
    // Без файла и ссылки готовым не отметить.
    await ui.click($.button('Отчёт готов', card));
    await ui.click(`${card}.querySelector('form.note button[type=submit]')`);
    await ui.waitFor(`(document.querySelector('[data-testid="report-card"] .form-error[role="alert"]')?.textContent ?? '').includes('Приложите файл')`, 'отказ без файла');
    await ui.setFiles('[data-testid=report-files] input[type=file]', [tempFile('Акт.pdf', tinyPdf('Akt')), tempFile('письмо.eml', 'Subject: x')]);
    await ui.waitFor(`!!${card}.querySelector('[data-file="Акт.pdf"]')`, 'файл приложен');
    assert.match(await ui.text(`${card}.querySelector('[data-upload="письмо.eml"] [role=alert]')`), /Сохраните письмо в PDF/);
    await ui.waitFor(`!!${card}.querySelector('canvas')`, 'просмотр PDF');
    await ui.click($.button('Отчёт готов', card));
    await ui.click(`${card}.querySelector('form.note button[type=submit]')`);
    await ui.waitFor(`${card}?.querySelector('.chip')?.textContent === 'Готов'`, 'статус «Готов»');
    assert.equal(await ui.evaluate(`!!${$.button('Изменить', card)}`), false, 'готовый не правится');
    assert.equal(await ui.evaluate(`!!${card}.querySelector('[data-testid=file-drop]')`), false, 'файлы не добавляются');
    const r = await api('GET', `/api/v1/reports/${auditId}`);
    assert.equal((await call('PATCH', `/api/v1/reports/${auditId}`, { version: r.version, title: 'Другое' })).status, 409);
  });

  it('без доступа отчёт не виден нигде; открыли доступ — виден; закрыли — снова 404', async () => {
    const fileId = (await api('GET', `/api/v1/reports/${auditId}`)).files[0].file.id;
    const seen = async () => ({
      card: (await call('GET', `/api/v1/reports/${auditId}`)).status, file: await ui.evaluate(`fetch('/api/v1/files/${fileId}/content').then((r) => r.status)`),
      count: (await api('GET', '/api/v1/reports')).counts.find((c) => c.type === 'audit')?.count ?? 0,
    });
    await loginAs(reader.login, reader.password);
    assert.deepEqual(await seen(), { card: 404, file: 404, count: 0 });
    await go('/reports', `!!document.querySelector('[data-testid=reports-total]')`, 'список');
    assert.equal(await ui.evaluate(`!!${$.button('+ Отчёт')} || !!document.querySelector('[data-type=audit]')`), false, 'нет ни кнопки, ни чипа');
    await loginAs(LOGIN, PASSWORD);
    await go(`/reports?report=${auditId}`, `!!${card}?.querySelector('[data-testid=report-viewers]')`, 'доступ в карточке');
    await ui.click($.button('Выбрать сотрудников', card));
    const option = `[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.includes(${JSON.stringify(reader.fullName)}))`;
    await ui.waitFor(`!!${option}`, 'сотрудник в списке');
    await ui.click(option);
    await ui.press('Escape');
    await ui.click($.button('Открыть доступ', card));
    const row = `${card}.querySelector(${JSON.stringify(`[data-viewer="${reader.fullName}"]`)})`;
    await ui.waitFor(`!!${row}`, 'доступ открыт');
    await loginAs(reader.login, reader.password);
    assert.deepEqual(await seen(), { card: 200, file: 200, count: 1 });
    await go(`/reports?report=${auditId}`, `${card}?.textContent.includes(${JSON.stringify(title)})`, 'назначенный читает');
    assert.equal(await ui.evaluate(`!!${card}.querySelector('[data-testid=report-viewers]') || !!${$.button('Исправить', card)}`), false, 'только чтение');
    await loginAs(LOGIN, PASSWORD);
    await go(`/reports?report=${auditId}`, `!!${row}`, 'карточка у ведущего');
    await ui.click($.button('Закрыть доступ', row));
    await ui.waitFor(`${row}?.textContent.includes('закрыл')`, 'доступ закрыт, строка осталась');
    await loginAs(reader.login, reader.password);
    assert.deepEqual(await seen(), { card: 404, file: 404, count: 0 });
    await loginAs(LOGIN, PASSWORD);
  });

  it('PDF загружается, а кнопки под предпросмотром не сдвигаются: 1440 и 375 px (1.18.1)', async () => {
    // Положение внутри карточки, а не на экране: прокрутка не мешает сравнению.
    const place = () => ui.evaluate(`(() => { const p = ${card}.querySelector('.ev-prev'); const v = ${card}.querySelector('[data-testid=report-viewers]');
      return { gap: Math.round(v.getBoundingClientRect().top - p.getBoundingClientRect().top), height: Math.round(p.getBoundingClientRect().height) }; })()`);
    try {
      for (const [w, h] of [[1440, 1000], [375, 812]]) {
        await ui.viewport(w, h);
        ui.holdResponses('/content');
        let before;
        try {
          await go(`/reports?report=${auditId}`, `!!${card}?.querySelector('[data-testid=report-viewers]') && ${card}.querySelector('.ev-prev')?.textContent.includes('Загрузка')`, `карточка до загрузки PDF, ${w}`);
          before = await place();
        } finally {
          await ui.releaseResponses();
        }
        await ui.waitFor(`${card}.querySelector('.ev-prev')?.getAttribute('aria-busy') === 'false' && !!${card}.querySelector('canvas')`, `PDF показан, ${w}`);
        assert.ok(before.height > 200, `место отведено заранее: ${before.height}`);
        assert.deepEqual(await place(), before, `кнопки на месте, ${w} px`);
      }
    } finally {
      await ui.viewport(1440, 1000);
    }
  });

  it('исправление — новая версия с комментарием; удалили черновик — открылась готовая; архив', async () => {
    await go(`/reports?report=${auditId}`, `!!${$.button('Исправить', card)}`, 'готовый отчёт');
    await ui.click($.button('Исправить', card));
    await ui.type(`${card}.querySelector('form.note textarea')`, 'Уточнён срок');
    await ui.click($.button('Создать версию', card));
    await ui.waitFor(`${card}?.textContent.includes('версия 2') && ${card}.textContent.includes('Уточнён срок')`, 'черновик версии 2');
    assert.notEqual(await idInUrl(), auditId);
    await ui.click($.button('Удалить черновик', card));
    await ui.click(`${card}.querySelector('form.note button[type=submit]')`);
    await ui.waitFor(`!!${$.button('В архив', card)}`, 'открыта готовая версия');
    assert.equal(await idInUrl(), auditId);
    await ui.click($.button('В архив', card));
    await ui.click(`${card}.querySelector('form.note button[type=submit]')`);
    await ui.waitFor(`[...${card}.querySelectorAll('.chip')].some((c) => c.textContent === 'в архиве')`, 'в архиве');
    await go('/reports?archived=1', `!!${$.row(title)}`, 'в списке архива');
  });

  it('отчёт с уже заполненным письмом: блок в карточке виден, правка формой письмо не стирает', async () => {
    const day = '2026-01-15';
    const r = await api('POST', '/api/v1/reports', { type: 'risk', title: `${RUN} С письмом`, periodStart: day, periodEnd: day, letter: { subject: 'Прежняя тема', body: 'Прежний текст' } });
    await go(`/reports?report=${r.id}`, `${card}?.querySelector('[data-testid=report-letter]')?.textContent.includes('Прежняя тема')`, 'письмо в карточке');
    await ui.click($.button('Изменить', card));
    await ui.waitFor(`!!${$.field('Название', dialog)}`, 'форма правки');
    assert.equal(await ui.evaluate(`${dialog}.textContent.includes('Письмо')`), false, '«Письма» в правке нет');
    await ui.type($.field('Название', dialog), `${RUN} Новое название`);
    await ui.click($.button('Сохранить', dialog));
    await ui.waitFor(`!${dialog} && ${card}?.textContent.includes(${JSON.stringify(`${RUN} Новое название`)})`, 'правка сохранена');
    const saved = await api('GET', `/api/v1/reports/${r.id}`);
    assert.deepEqual([saved.letter.subject, saved.letter.body], ['Прежняя тема', 'Прежний текст']);
    await api('DELETE', `/api/v1/reports/${r.id}?version=${saved.version}`);
  });

  it('«По задачам» — в «Отчётах»; прежний адрес ведёт туда с фильтрами', async () => {
    await go('/tasks/report?late=1', `location.pathname === '/reports/tasks' && location.search.includes('late=1')`, 'переадресация');
    await ui.waitFor(`!!document.querySelector('[data-testid=stats-filters]')`, 'страница отчёта');
    await ui.click(`document.querySelector('a.rep-tab[href="/reports"]')`);
    await ui.waitFor(`location.pathname === '/reports'`, 'вкладка «Отчёты»');
  });
});

describe('свои разделы реестров и задач (1.18.0)', () => {
  it('«Реестр рисков» и «Инциденты»: прежняя ссылка на запись открывает её в новом разделе; в «Других» их нет', async () => {
    const regs = (await api('GET', '/api/v1/registers')).items;
    for (const [key, path, h1] of [['risks', '/risks', 'Реестр рисков'], ['incidents', '/incidents', 'Инциденты']]) {
      const reg = await api('GET', `/api/v1/registers/${regs.find((r) => r.systemKey === key).id}`);
      const rec = await api('POST', `/api/v1/registers/${reg.id}/records`, { values: { [reg.fields.find((f) => f.isTitle).id]: `${RUN} ${key}` } });
      await ui.goto(`/registers?record=${rec.id}&n=${++seq}#${reg.id}/records`);
      await ui.waitFor(`location.pathname === ${JSON.stringify(path)} && location.search.includes(${JSON.stringify(rec.id)})`, `${h1}: переадресация`);
      await ui.waitFor(`document.querySelector('h1')?.textContent === ${JSON.stringify(h1)} && document.querySelector('aside.drawer')?.textContent.includes(${JSON.stringify(`${RUN} ${key}`)})`, `${h1}: карточка записи`);
      const found = (await api('GET', `/api/v1/search?q=${encodeURIComponent(`${RUN} ${key}`)}`)).records.items.find((x) => x.id === rec.id);
      assert.equal(found?.link, `${path}?record=${rec.id}`);
      await go(`${path}/tasks`, `!!document.querySelector('[role=tab][aria-selected=true]')`, 'вкладка «Задачи»');
      assert.equal(await ui.text(`document.querySelector('[role=tab][aria-selected=true]')`), 'Задачи');
      await go(`${path}/fields`, `!!document.querySelector('.reg-split')`, 'поля');
    }
    await ui.goto(`/registers?n=${++seq}`);
    await ui.waitFor(`!!document.querySelector('.v-tree [data-branch=system]')`, 'дерево «Других»');
    await ui.click(`document.querySelector('.v-tree [data-branch=system]')`);
    await ui.waitFor(`document.querySelectorAll('.v-tree button.tn').length > 5`, 'ветка «Системные»');
    const names = await ui.evaluate(`[...document.querySelectorAll('.v-tree button.tn .t')].map((t) => t.textContent)`);
    for (const key of ['risks', 'incidents']) assert.ok(!names.includes(regs.find((r) => r.systemKey === key).name));
  });

  it('«Задачи»: чистый адрес — свои задачи; вкладка «Из разделов» с чипами; ссылка без раздела показывает все', async () => {
    const cats = (await api('GET', '/api/v1/catalogs/task_categories/items')).items;
    await api('POST', '/api/v1/tasks', { title: `${RUN} поручение`, categoryId: cats.find((c) => !c.systemKey).id });
    await go('/tasks?mode=list', `!!${$.row(`${RUN} поручение`)}`, 'задача в «Задачах»');
    await ui.click(`[...document.querySelectorAll('.task-tabs button')].find((b) => b.textContent === 'Из разделов')`);
    await ui.waitFor(`location.search.includes('scope=modules') && !!document.querySelector('[data-module=mail]') && !${$.row(`${RUN} поручение`)}`, 'вкладка «Из разделов»');
    await ui.click(`document.querySelector('[data-module=document]')`);
    await ui.waitFor(`location.search.includes('module=document')`, 'чип в адресе');
    await go(`/tasks?v=unassigned`, `!!document.querySelector('[data-testid=scope-note]') && !!${$.row(`${RUN} поручение`)}`, 'прежняя ссылка — все разделы');
    await ui.click($.button('Только «Задачи»'));
    await ui.waitFor(`!document.querySelector('[data-testid=scope-note]')`, 'снова «Задачи»');
  });

  it('«Уязвимости»: «Задачи и сроки» и «Автоматизации» открываются из дерева', async () => {
    await go('/vulns', `!!document.querySelector('a.tn[href="/vulns/tasks"]')`, 'дерево');
    await ui.click(`document.querySelector('a.tn[href="/vulns/tasks"]')`);
    await ui.waitFor(`document.querySelector('.v-root h1')?.textContent === 'Задачи и сроки' && !!document.querySelector('[data-testid=vt-empty], [data-testid=vuln-task-groups]')`, 'задачи');
    await ui.click(`document.querySelector('a.tn[href="/vulns/automations"]')`);
    await ui.waitFor(`document.querySelector('.v-root h1')?.textContent.startsWith('Автоматизации')`, 'автоматизации');
  });
});
