// Расчёт графиков: шкала, путь линии, разведение подписей. Без React — проверяется тестом.

/** Верх шкалы: круглое чётное число не меньше максимума (середина шкалы — тоже целое). */
export function axisMax(values: readonly number[]): number {
  const max = Math.max(0, ...values);
  if (max <= 2) return 2;
  const pow = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((k) => k * pow).find((v) => v >= max && v % 2 === 0) ?? 10 * pow;
}

export function linePath(points: readonly (readonly [number, number])[]): string {
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join('');
}

/** Подписи у концов линий не накладываются: ближе `gap` — нижняя сдвигается вниз, а у края — верхняя вверх. */
export function spread(positions: readonly number[], gap: number): number[] {
  const order = positions.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  for (let k = 1; k < order.length; k++) {
    const [prev, cur] = [order[k - 1], order[k]];
    if (prev && cur && cur.p - prev.p < gap) cur.p = prev.p + gap;
  }
  for (let k = order.length - 1, limit = 100; k >= 0; k--, limit -= gap) {
    const cur = order[k];
    if (cur && cur.p > limit) cur.p = limit;
  }
  const out = [...positions];
  for (const o of order) out[o.i] = o.p;
  return out;
}
