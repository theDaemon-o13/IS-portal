// Кнопка с выпадающим меню в <body> (1.18.1): в таблицах с прокруткой обычное меню обрезалось бы контейнером.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Overlay } from './Overlay';

export function FloatingMenu({ label, title, className = 'btn ghost sm', button, role = 'menu', children }: {
  /** Имя кнопки и меню для чтения с экрана. */
  label: string; title?: string; className?: string; button: ReactNode; role?: 'menu' | 'group';
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const close = (focus = true) => { setOpen(false); if (focus) btn.current?.focus(); };

  useLayoutEffect(() => {
    if (!open) return undefined;
    const r = btn.current?.getBoundingClientRect();
    const p = pop.current?.getBoundingClientRect();
    if (r && p) {
      const left = Math.max(8, Math.min(r.right - p.width, window.innerWidth - p.width - 8));
      const down = r.bottom + 6 + p.height <= window.innerHeight - 8;
      setPos({ left, top: down ? r.bottom + 6 : Math.max(8, r.top - 6 - p.height) });
    }
    pop.current?.querySelector<HTMLElement>('button:not(:disabled),input')?.focus();
    // Список Select внутри меню рисуется в <body>: щелчок и прокрутка в нём — это ещё работа с меню.
    const inSelect = (n: Node) => n instanceof Element && !!n.closest('[data-sel-pop]');
    const onDown = (e: PointerEvent) => {
      const n = e.target as Node;
      if (!inSelect(n) && !pop.current?.contains(n) && !btn.current?.contains(n)) close(false);
    };
    const onScroll = (e: Event) => { if (!pop.current?.contains(e.target as Node) && !inSelect(e.target as Node)) close(false); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);

  return (
    <>
      <button ref={btn} type="button" className={className} aria-haspopup={role === 'menu' ? 'menu' : true} aria-expanded={open} aria-label={label} title={title}
        onClick={(e) => { e.stopPropagation(); setPos({ visibility: 'hidden' }); setOpen(!open); }}>{button}</button>
      {open && (
        <Overlay>
          <div ref={pop} className="pop float-menu" role={role} aria-label={label} style={pos}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
              if (e.key === 'Tab' && role === 'menu') { close(); return; }
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
              e.preventDefault();
              const items = [...(pop.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input') ?? [])];
              const i = items.indexOf(document.activeElement as HTMLElement);
              items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
            }}>
            {children(close)}
          </div>
        </Overlay>
      )}
    </>
  );
}
