/** Делит текст на куски «совпало с запросом / нет» — без учёта регистра, запрос целиком, как ищет backend. */
export function splitHits(text: string, q: string): { text: string; hit: boolean }[] {
  const needle = q.trim();
  if (!needle || !text) return [{ text, hit: false }];
  const re = new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'giu');
  // split с группой: совпадения всегда на нечётных местах.
  return text.split(re).map((t, i) => ({ text: t, hit: i % 2 === 1 })).filter((p) => p.text !== '');
}
