import { splitHits } from './highlight-logic';

/** Текст с подсветкой найденного: для списков с поиском. */
export function Highlight({ text, q }: { text: string; q: string }) {
  return <>{splitHits(text, q).map((p, i) => (p.hit ? <mark key={i} className="hit">{p.text}</mark> : p.text))}</>;
}
