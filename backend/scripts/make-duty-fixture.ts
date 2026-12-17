// Собрать вымышленную форму графика дежурств для тестов импорта (1.15.0): test/fixtures/duty-form-2026-12.xlsx.
//   npx tsx scripts/make-duty-fixture.ts
import { writeFileSync } from 'node:fs';
import { buildDutyForm } from '../src/test/duty-form-fixture.js';

const out = new URL('../test/fixtures/duty-form-2026-12.xlsx', import.meta.url);
writeFileSync(out, await buildDutyForm());
process.stdout.write(`Записан ${out.pathname}\n`);
