// 1.17.0: файлы в задачах и комментариях (выбор, перетаскивание, вставка снимка, отказ по типу, снятие, архив), файл при
// создании, скрепка на карточке; очистка автозадач реестров с вводом числа. Данные вымышленные.
//   npm run test:e2e -- e2e/task-files.e2e.mjs      SHOTS_DIR=<каталог> — ещё и снимки в обеих темах, 1440 и 375 px
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { $, launchBrowser, sleep } from './browser.mjs';
import { tempFile, tinyPdf } from './files.mjs';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const RUN = `E2E-${Date.now().toString(36)}`;
const SHOTS = process.env.SHOTS_DIR;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let ui;
let seq = 0;
let me;
let categoryId;
const made = [];

async function api(method, path, body) {
  const r = await ui.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify(body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })}).then(async (x) => ({ status: x.status, text: await x.text() }))`);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path} → ${r.status} ${r.text}`);
  return r.text ? JSON.parse(r.text) : null;
}
const newTask = async (title) => {
  const t = await api('POST', '/api/v1/tasks', { title: `${RUN} ${title}`, categoryId, assigneeId: me.id });
  made.push(t.id);
  return t;
};
const files = `document.querySelector('[data-testid=task-files]')`;
const fileRow = (name) => `${files}?.querySelector('li[data-file=${JSON.stringify(name)}]')`;
const names = `[...(${files}?.querySelectorAll('.tf-name') ?? [])].map((b) => b.textContent)`;
const openCard = async (id) => {
  await ui.goto(`/tasks?mode=list&task=${id}&n=${++seq}`);
  await ui.waitFor(`!!${files}`, 'блок «Файлы»');
};
/** Файл в DataTransfer страницы — для перетаскивания и вставки. */
const transfer = (name, type, b64) => `(() => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob('${b64}'), (c) => c.charCodeAt(0))], ${JSON.stringify(name)}, { type: '${type}' })); return d; })()`;

async function shots(name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const th of ['light', 'dark']) {
    for (const [w, h] of [[1440, 900], [375, 812]]) {
      await ui.evaluate(`document.documentElement.setAttribute('data-theme', '${th}')`);
      await ui.viewport(w, h);
      await sleep(400);
      await ui.evaluate(`document.querySelector('[data-testid=auto-cleanup], [data-testid=task-files]')?.scrollIntoView({ block: 'start' })`);
      await sleep(200);
      writeFileSync(join(SHOTS, `${name}-${th}-${w}.jpg`), await ui.screenshot('jpeg', 82));
      const over = await ui.evaluate(`[document.documentElement.scrollWidth - document.documentElement.clientWidth, ...[...document.querySelectorAll('.dp-b, .modal')].map((e) => e.scrollWidth - e.clientWidth)]`);
      assert.ok(over.every((x) => x <= 1), `${name} ${th} ${w}: горизонтальная прокрутка ${over}`);
    }
  }
  await ui.viewport(1440, 900);
}

before(async () => {
  assert.ok(process.env.E2E_LOGIN && process.env.E2E_PASSWORD, 'Задайте E2E_LOGIN и E2E_PASSWORD');
  ui = await launchBrowser({ baseUrl: BASE });
  await ui.goto('/login');
  await ui.type(`document.querySelector('input[name=username]')`, process.env.E2E_LOGIN);
  await ui.type(`document.querySelector('input[name=password]')`, process.env.E2E_PASSWORD);
  await ui.click(`document.querySelector('form button[type=submit]')`);
  await ui.waitFor(`location.pathname !== '/login'`, 'вход');
  me = (await api('GET', '/api/v1/auth/me')).user;
  const cats = (await api('GET', '/api/v1/catalogs/task_categories/items')).items;
  categoryId = (cats.find((c) => !c.systemKey) ?? cats[0]).id;
});

after(async () => {
  if (!ui) return;
  for (const id of made) {
    const t = await api('GET', `/api/v1/tasks/${id}`).catch(() => null);
    if (t && !t.archived) await api('POST', `/api/v1/tasks/${id}/archive`, { version: t.version }).catch(() => undefined);
  }
  assert.deepEqual(ui.consoleErrors, [], 'ошибки JavaScript в странице');
  ui.close();
});

describe('файлы в задачах (1.17.0)', () => {
  it('выбрать два файла, из них запрещённый: один приложен, у второго — ошибка строкой; просмотр PDF; снять', async () => {
    const t = await newTask('Файлы');
    await openCard(t.id);
    await ui.setFiles('[data-testid=task-files] input[type=file]', [tempFile('Акт проверки.pdf', tinyPdf('Akt')), tempFile('письмо.eml', 'Subject: x')]);
    await ui.waitFor(`!!${fileRow('Акт проверки.pdf')}`, 'файл в списке');
    assert.match(await ui.evaluate(`document.querySelector('[data-upload="письмо.eml"] [role=alert]')?.textContent`), /такой тип файла загрузить нельзя/);
    await ui.click(`document.querySelector('[data-upload="письмо.eml"] button')`);
    await ui.waitFor(`!document.querySelector('[data-upload]')`, 'строка ошибки скрыта');
    await ui.click(`${fileRow('Акт проверки.pdf')}.querySelector('.tf-name')`);
    await ui.waitFor(`!!document.querySelector('[data-testid=file-viewer] canvas')`, 'просмотр PDF');
    await ui.press('Escape');
    await ui.waitFor(`!document.querySelector('[data-testid=file-viewer]') && !!${files}`, 'просмотр закрыт, карточка открыта');
    await ui.click(`${fileRow('Акт проверки.pdf')}.querySelector('button[title="Убрать из задачи"]')`);
    await ui.click($.button('Убрать', fileRow('Акт проверки.pdf')));
    await ui.waitFor(`!${fileRow('Акт проверки.pdf')}`, 'файл убран');
    assert.match((await api('GET', `/api/v1/tasks/${t.id}/history`)).items.map((h) => h.summary).join('\n'), /убран файл «Акт проверки\.pdf»/);
  });

  it('перетащить и вставить снимок Ctrl+V; снимок в комментарии виден и в «Файлах»; скрепка с числом; в архиве — только чтение', async () => {
    const t = await newTask('Снимки');
    await openCard(t.id);
    const zone = `${files}.querySelector('[data-testid=file-drop]')`;
    await ui.evaluate(`${zone}.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: ${transfer('a.png', 'image/png', PNG)} }))`);
    await ui.waitFor(`${zone}.textContent.includes('Отпустите, чтобы прикрепить 1 файл')`, 'подсказка при перетаскивании');
    await ui.evaluate(`${zone}.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: ${transfer('схема.png', 'image/png', PNG)} }))`);
    await ui.waitFor(`!!${fileRow('схема.png')}`, 'перетащенный файл');
    const paste = (target) => ui.evaluate(`${target}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: ${transfer('image.png', 'image/png', PNG)} }))`);
    await paste('document.body');
    await ui.waitFor(`${names}.some((n) => /^Снимок \\d{4}-/.test(n))`, 'вставленный снимок');
    const comment = `document.querySelector('textarea[aria-label="Комментарий"]')`;
    await paste(comment);
    await ui.waitFor(`!!${comment}.closest('form').querySelector('.file-list .file')`, 'файл у комментария');
    assert.equal(await ui.evaluate(`${names}.length`), 2, 'снимок для комментария не попал в «Файлы» до отправки');
    await ui.click($.button('Добавить комментарий'));
    await ui.waitFor(`${names}.length === 3 && !!document.querySelector('.cmt .file-list .tf-name')`, 'комментарий с файлом');
    await shots('task-files');
    await ui.goto(`/tasks?mode=board&n=${++seq}`);
    await ui.waitFor(`document.querySelector('[data-task="${t.id}"] [data-testid=card-files]')?.textContent.trim() === '3'`, 'скрепка на карточке');
    await ui.goto(`/tasks?mode=list&q=${encodeURIComponent(RUN)}&n=${++seq}`);
    await ui.waitFor(`document.querySelector('tr[data-task="${t.id}"] [data-testid=card-files]')?.textContent.trim() === '3'`, 'скрепка в списке');
    const cur = await api('GET', `/api/v1/tasks/${t.id}`);
    await api('POST', `/api/v1/tasks/${t.id}/archive`, { version: cur.version });
    await openCard(t.id);
    await ui.waitFor(`${names}.length === 3`, 'файлы архивной задачи видны');
    assert.equal(await ui.evaluate(`!!${files}.querySelector('input[type=file]') || !!${files}.querySelector('button[title="Убрать из задачи"]')`), false);
  });

  it('файл при создании задачи', async () => {
    await ui.goto(`/tasks?mode=list&n=${++seq}`);
    await ui.waitFor(`!!${$.button('+ Задача')}`, 'кнопка «+ Задача»');
    await ui.click($.button('+ Задача'));
    await ui.type($.field('Тема задачи', `document.querySelector('form.quick')`), `${RUN} С файлом`);
    await ui.setFiles('.new-task input[type=file]', [tempFile('план.txt', 'Вымышленный план')]);
    await ui.waitFor(`!!document.querySelector('.new-task [data-file="план.txt"]')`, 'файл загружен');
    await ui.click($.button('Назначить'));
    await ui.waitFor(`!document.querySelector('.new-task')`, 'окно закрыто');
    const t = (await api('GET', `/api/v1/tasks/list?archived=false&group=false&q=${encodeURIComponent(`${RUN} С файлом`)}`)).items[0];
    made.push(t.id);
    assert.equal(t.fileCount, 1);
  });
});

describe('очистка автозадач реестров (1.17.0)', () => {
  it('закрывающим сделали статус с накопленными автозадачами: предпросмотр, ввод числа, архив с причиной, повтор — пусто', async () => {
    const label = await api('POST', '/api/v1/catalogs/notify_recipients/items', { value: `${RUN} Дежурные` });
    let reg = await api('POST', '/api/v1/registers', { name: `${RUN} Реестр` });
    reg = await api('POST', `/api/v1/registers/${reg.id}/fields`, { label: 'Срок', type: 'date' });
    const f = (l) => reg.fields.find((x) => x.label === l);
    const title = reg.fields.find((x) => x.isTitle);
    const status = reg.fields.find((x) => x.isStatus);
    const open = status.options.find((o) => !o.isClosed);
    await api('POST', `/api/v1/registers/${reg.id}/automations`, { condition: { kind: 'overdue', fieldId: f('Срок').id }, action: { eventType: 'notify', recipients: [{ kind: 'label', itemId: label.id }] } });
    for (const n of [1, 2, 3]) await api('POST', `/api/v1/registers/${reg.id}/records`, { values: { [title.id]: `Запись ${n}`, [status.id]: open.id, [f('Срок').id]: '2026-01-10' } });
    await api('POST', `/api/v1/registers/${reg.id}/automations/run`);
    await api('PATCH', `/api/v1/register-field-options/${open.id}`, { version: status.version ?? reg.version, isClosed: true });

    await ui.goto(`/registers?n=${++seq}#${reg.id}/tasks`);
    await ui.waitFor(`!!${$.button('Цепочки и очистка')}`, 'вкладка «Задачи» реестра');
    await ui.click($.button('Цепочки и очистка'));
    const box = `document.querySelector('[data-testid=auto-cleanup]')`;
    const line = `${box}?.querySelector('tr[data-chain*="${RUN} Реестр"]')`;
    await ui.waitFor(`!!${line}`, 'цепочка реестра в предпросмотре');
    assert.deepEqual(await ui.evaluate(`[...${line}.querySelectorAll('td.mono')].map((x) => x.textContent)`), ['3', '3', '0', '0', '0']);
    // Остальные цепочки базы не трогаем: снимаем с них отметку.
    await ui.evaluate(`[...${box}.querySelectorAll('tbody tr')].filter((r) => !r.dataset.chain.includes('${RUN}')).forEach((r) => { const c = r.querySelector('input'); if (c.checked) c.click(); })`);
    await ui.waitFor(`!!${$.button('Убрать в архив… (3)')}`, 'выбрано 3');
    await shots('cleanup');
    await ui.click($.button('Убрать в архив… (3)'));
    const dlg = `document.querySelector('[data-testid=cleanup-confirm]')`;
    await ui.waitFor(`!!${dlg}`, 'окно с вводом числа');
    await ui.type(`${dlg}.querySelector('input')`, '2');
    assert.equal(await ui.evaluate(`${dlg}.querySelector('button[type=submit]').disabled`), true);
    await ui.type(`${dlg}.querySelector('input')`, '3');
    await ui.click(`${dlg}.querySelector('button[type=submit]')`);
    await ui.waitFor(`!${dlg} && !${line}`, 'цепочки больше нет в предпросмотре');
    const gone = (await api('GET', `/api/v1/tasks/list?archived=true&group=false&q=${encodeURIComponent('Запись 1')}`)).items.find((t) => t.record?.registerId === reg.id);
    await openCard(gone.id).catch(() => undefined);
    await ui.waitFor(`document.querySelector('[data-testid=archive-reason]')?.textContent.includes('Запись закрыта')`, 'причина архивации в карточке');
  });
});
