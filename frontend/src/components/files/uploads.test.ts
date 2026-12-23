import { describe, expect, it } from 'vitest';
import { clipboardFiles, pastedName } from './uploads';

const AT = new Date(2026, 11, 23, 9, 5, 7);

describe('вставка из буфера', () => {
  it('снимок экрана получает имя с датой, у обычного файла имя прежнее', () => {
    expect(pastedName('image.png', AT)).toBe('Снимок 2026-12-23 09-05-07.png');
    expect(pastedName('IMAGE.JPEG', AT)).toBe('Снимок 2026-12-23 09-05-07.jpeg');
    expect(pastedName('Отчёт.pdf', AT)).toBe('Отчёт.pdf');
  });

  it('ячейки Excel (текст и картинка вместе) — это текст, а не файл', () => {
    const png = new File(['x'], 'image.png', { type: 'image/png' });
    const data = (types: string[]) => ({ types, files: [png, png] }) as unknown as DataTransfer;
    expect(clipboardFiles(data(['text/plain', 'Files']))).toEqual([]);
    expect(clipboardFiles(null)).toEqual([]);
    const names = clipboardFiles(data(['Files'])).map((f) => f.name);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });
});
