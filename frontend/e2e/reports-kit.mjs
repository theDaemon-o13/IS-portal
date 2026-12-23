// Права «Отчёты: ведение» и «Задачи: отчёт» роли супер-администратора на одноразовой базе e2e (1.18.0): по умолчанию их у неё нет.
export async function grantReports(ui) {
  await ui.evaluate(`(async () => {
    const roles = (await fetch('/api/v1/roles').then((r) => r.json())).items;
    const role = roles.find((r) => r.code === 'super_admin');
    for (const code of ['reports.manage', 'tasks.report']) {
      const res = await fetch('/api/v1/roles/' + role.id + '/permissions/' + code, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ granted: true }) });
      if (!res.ok) throw new Error(code + ': ' + res.status + ' ' + await res.text());
    }
  })()`);
}
