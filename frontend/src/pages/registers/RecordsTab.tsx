import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  registersApi, VULN_REGISTER_KEY, type BulkSelection, type ImportPreview, type RegisterDetail, type RegisterField, type RegisterRecord, type RecordPage,
  FILTER_PARAMS,
} from '../../api/registers';
import { useToast } from '../../components/Toast';
import { BulkDialog, type BulkMode } from './BulkDialog';
import { isPicked, NOTHING, pickedCount, pickPage, selectionBody, togglePicked, type Picked } from './bulk';
import { CellEditor } from './CellEditor';
import { ImportDialog } from './ImportDialog';
import { KscGuide, kscGuideHidden } from './KscGuide';
import { RefreshDialog } from './RefreshDialog';
import {
  BASIS_TONES, deadlineChip, deadlineFieldOf, describeFilter, filterFromParams, formatDate, inlineEditable, isScoreRule, nextCell, optionTone, parseHidden, pinOffsets, visibleColumns,
} from './logic';
import { ExportZipDialog } from './ExportZipDialog';
import { rkeys } from './keys';
import { RecordDrawer } from './RecordDrawer';
import { LetterRefText, useLetterRefs, type LetterRefs } from '../awareness/LetterRef';
import { MAILINGS_KEY } from '../awareness/logic';
import { Select } from '../../components/Select';
import { FloatingMenu } from '../../components/FloatingMenu';
import { EmptyRow, ErrorRow, SkeletonRows } from '../../components/TableState';

interface Col {
  key: string;
  label: string;
  field?: RegisterField;
}

/** Колонка контроля сроков (не поле реестра): сортировка «срочное сначала» на сервере. */
const DEADLINE_KEY = 'deadline';

const pinKey = (id: string) => `ibportal.registers.pin.${id}`;
/** По умолчанию закреплены 2 столбца, как в прототипе. */
export const DEFAULT_PIN = 2;
export function parsePin(raw: string | null): number {
  if (raw === null || raw.trim() === '') return DEFAULT_PIN;
  const v = Number(raw);
  return Number.isInteger(v) && v >= 0 && v <= 4 ? v : DEFAULT_PIN;
}
function loadPin(id: string): number {
  try {
    return parsePin(window.localStorage.getItem(pinKey(id)));
  } catch {
    return DEFAULT_PIN;
  }
}
function savePin(id: string, n: number) {
  try {
    window.localStorage.setItem(pinKey(id), String(n));
  } catch {
    // хранилище недоступно — выбор просто не запомнится
  }
}

const hiddenKey = (id: string) => `ibportal.registers.hidden.${id}`;
function loadHidden(id: string): string[] {
  try {
    return parseHidden(window.localStorage.getItem(hiddenKey(id)));
  } catch {
    return [];
  }
}

/** Числа — по правому краю, чтобы сравнивать разряды. */
const isNumeric = (c: Col) => c.field?.type === 'number' || (c.field?.type === 'calc' && isScoreRule(c.field.calcRule));

/** Двойной щелчок правит ячейку, одинарный открывает карточку: карточка ждёт, не будет ли второго щелчка. */
const DOUBLE_CLICK_MS = 230;

function Cell({ rec, col, refs }: { rec: RegisterRecord; col: Col; refs?: LetterRefs }) {
  if (col.key === 'number') {
    return (
      <span className="mono">
        {rec.number}
        {rec.openTasks > 0 && <span className="ev-dot" title={`Открытых задач по записи: ${rec.openTasks}`} aria-label={`задач: ${rec.openTasks}`}>{rec.openTasks}</span>}
      </span>
    );
  }
  if (col.key === DEADLINE_KEY) {
    const chip = deadlineChip(rec.deadline);
    if (!chip) return <span className="faint">—</span>;
    return <span className={`chip ${chip.cls}`} title={rec.deadline?.date ? `Срок: ${formatDate(rec.deadline.date)}` : undefined}>{chip.text}</span>;
  }
  const f = col.field as RegisterField;
  // Поле «Файл» — значок с числом файлов; статус основания — метка состояния (этап 8б).
  if (f.type === 'file') {
    const n = rec.files[f.id]?.length ?? 0;
    return n ? <span className="chip" title={rec.display[f.id]} aria-label={`файлов: ${n}`}>📎 {n}</span> : <span className="faint">—</span>;
  }
  const basis = rec.basis[f.id];
  if (basis) return <span className={`chip ${BASIS_TONES[basis.state] ?? ''}`} title={basis.text}>{basis.text}</span>;
  const text = rec.display[f.id] ?? '';
  if (!text) return <span className="faint">—</span>;
  if (refs && f.systemKey === 'letter') return <LetterRefText text={text} refs={refs} />;
  if (f.type === 'number' || f.type === 'date' || f.type === 'calc') return <span className="mono">{text}</span>;
  if (f.type === 'catalog') return <span className="chip">{text}</span>;
  if (f.type === 'select' || f.type === 'decision') {
    const closed = f.isStatus && rec.closed;
    const tone = optionTone(f.options.find((o) => o.id === rec.values[f.id]));
    const manual = rec.manualFieldIds.includes(f.id);
    return (
      <span className={`chip ${closed ? '' : tone ?? (f.isStatus ? 'acc' : 'info')}`} title={manual ? 'Исправлено вручную' : undefined}>
        {text}{manual ? ' ✎' : ''}
      </span>
    );
  }
  // Подсказка с полным текстом; многострочный бывает до 20 000 символов — в подсказке первая тысяча.
  return <span title={text.length > 1000 ? `${text.slice(0, 1000)}…` : text}>{text}</span>;
}

/** Загруженные отчёты сканера: отдел · дата · хостов · уязвимостей, внутри — хосты. */
export function RecordsTab({ reg, canEdit, canDelete }: { reg: RegisterDetail; canEdit: boolean; canDelete: boolean }) {
  const toast = useToast();
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const deadline = deadlineFieldOf(reg);
  const isVulns = reg.systemKey === VULN_REGISTER_KEY;
  // Реестр со сроками открывается «срочное сначала», как в прототипе.
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>(deadline ? { key: DEADLINE_KEY, dir: 'asc' } : { key: 'number', dir: 'desc' });
  const [archived, setArchived] = useState(false);
  // «Архив»: только архивные записи — посмотреть и вернуть выбранные.
  const [archiveView, setArchiveView] = useState(false);
  const [withTasks, setWithTasks] = useState(false);
  const [picked, setPicked] = useState<Picked>(NOTHING);
  const [bulk, setBulk] = useState<{ mode: BulkMode; selection: BulkSelection } | null>(null);
  const [pin, setPin] = useState(() => loadPin(reg.id));
  const changePin = (n: number) => { setPin(n); savePin(reg.id, n); };
  const [hidden, setHiddenState] = useState(() => loadHidden(reg.id));
  const setHidden = (ids: string[]) => {
    setHiddenState(ids);
    try { window.localStorage.setItem(hiddenKey(reg.id), JSON.stringify(ids)); } catch { /* хранилище недоступно — выбор просто не запомнится */ }
  };
  const qc = useQueryClient();
  const [edit, setEdit] = useState<{ id: string; fieldId: string } | null>(null);
  const clickTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(clickTimer.current), []);
  // ?record=<id> — открыть карточку записи по ссылке (из доказательства, задачи).
  // Адрес реестра — в хеше (#id/records): убираем только ?record, не трогая хеш.
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  // Фильтр из ссылки дашборда (?state=open&f=…): виден плашкой, крестик снимает его, хеш реестра остаётся.
  const filter = filterFromParams(params);
  const filterParts = describeFilter(reg, filter);
  const clearFilter = () => {
    const next = new URLSearchParams(params);
    for (const k of FILTER_PARAMS) next.delete(k);
    const search = next.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash }, { replace: true });
  };
  // Фильтр по полю-измерению (релиз 1.1.0: например, «Отдел» в реестре уязвимостей) — тот же параметр f, что у ссылок дашборда.
  const dims = reg.fields.filter((f) => !f.archived && f.analyticsRole === 'dimension' && (f.type === 'select' || f.type === 'catalog'));
  const [dimField, setDimField] = useState('');
  const setFieldFilter = (fieldId: string, optionId: string) => {
    const next = new URLSearchParams(params);
    for (const k of FILTER_PARAMS) next.delete(k);
    if (optionId) next.set('f', `${fieldId}:${optionId}`);
    const search = next.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash }, { replace: true });
  };
  // Открытая карточка — в адресе (?record=<id>, 1.6.5): ссылкой можно поделиться, «Назад» закрывает карточку.
  // Переход по ссылке на запись этого же реестра (связь, обратная связь, поиск) открывает её карточку.
  const open = params.get('record');
  const setOpen = (id: string | null, replace = false) => {
    const next = new URLSearchParams(params);
    if (id) next.set('record', id); else next.delete('record');
    const search = next.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash }, { replace, preventScrollReset: true });
  };
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  // Файл импорта — для «Сравнения» (тот же файл, что в предпросмотре).
  const [importFile, setImportFile] = useState<File | null>(null);
  const [kscGuide, setKscGuide] = useState(false);
  const [zipOpen, setZipOpen] = useState(false);
  const hasFiles = reg.fields.some((f) => f.type === 'file' && !f.archived);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const headRefs = useRef<(HTMLTableCellElement | null)[]>([]);
  const [lefts, setLefts] = useState<number[]>([]);

  // Поиск — после паузы в наборе.
  useEffect(() => {
    const t = setTimeout(() => setQ(qInput.trim()), 300);
    return () => clearTimeout(t);
  }, [qInput]);

  const listKey = [...rkeys.records(reg.id), q, sort.key, sort.dir, archived, archiveView, withTasks, filter];
  const query = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam }) => registersApi.records(reg.id, {
      q, sort: sort.key, dir: sort.dir, includeArchived: archived, archivedOnly: archiveView, withTasks, filter, cursor: pageParam,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;
  // Выбор сбрасывается, когда меняются условия списка: «все по фильтру» относится к конкретному фильтру.
  const conditionsKey = JSON.stringify([q, archived, archiveView, withTasks, filter]);
  useEffect(() => setPicked(NOTHING), [conditionsKey]);
  const selectable = canEdit || canDelete;
  const nPicked = pickedCount(picked, total);
  const pageIds = rows.map((r) => r.id);
  // «Рассылки» (1.9.0): «Письмо» — ссылка на карточку существующего письма; номера страницы — одним запросом.
  const letterField = reg.systemKey === MAILINGS_KEY ? reg.fields.find((f) => f.systemKey === 'letter') : undefined;
  const letterRefs = useLetterRefs(letterField ? rows.map((r) => r.display[letterField.id] ?? '') : [], !!letterField);
  const pageAllPicked = pageIds.length > 0 && pageIds.every((id) => isPicked(picked, id));
  const startBulk = (mode: BulkMode) => setBulk({
    mode, selection: selectionBody(picked, { q, includeArchived: archived, archivedOnly: archiveView, withTasks, filter }),
  });
  const allCols = visibleColumns(reg).map((f): Col => ({ key: f.id, label: f.label, field: f }));
  // Заголовок записи (первый) не скрывается: без него строку не узнать.
  const fieldCols = allCols.filter((c, i) => i === 0 || !hidden.includes(c.key));
  // «Дней до срока» — сразу после заголовка записи.
  const cols: Col[] = [
    { key: 'number', label: '№' },
    ...fieldCols.slice(0, 1),
    ...(deadline ? [{ key: DEADLINE_KEY, label: 'Дней до срока' }] : []),
    ...fieldCols.slice(1),
  ];

  // Закреплённые столбцы: отступ слева = сумма ширин предыдущих.
  // Столбец с галочками закреплён всегда, закреплённые столбцы — правее него.
  const boxRef = useRef<HTMLTableCellElement | null>(null);
  useLayoutEffect(() => {
    const widths = headRefs.current.map((th) => th?.getBoundingClientRect().width ?? 0);
    const box = boxRef.current?.getBoundingClientRect().width ?? 0;
    setLefts(pinOffsets(widths, pin).map((x) => x + box));
  }, [pin, rows.length, reg.version, q, selectable, hidden, edit]);

  // Вычисляемые поля и сроки сортируются на сервере; решение другого отдела — нет.
  const sortable = (c: Col) => !c.field || c.field.type !== 'decision';
  const sortBy = (c: Col) => {
    if (!sortable(c)) return;
    const first = c.key === DEADLINE_KEY ? 'asc' : 'desc';
    setSort((s) => ({ key: c.key, dir: s.key === c.key ? (s.dir === 'asc' ? 'desc' : 'asc') : first }));
  };

  // Ячейка сохранена: запись заменяется на месте — список не перечитывается и не прыгает под курсором.
  const onCellSaved = (r: RegisterRecord) => {
    qc.setQueryData<InfiniteData<RecordPage, string | undefined>>(listKey, (d) => d && ({
      ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.map((x) => (x.id === r.id ? r : x)) })),
    }));
    qc.setQueryData(rkeys.record(r.id), r);
    for (const key of [rkeys.list, rkeys.history(r.id), rkeys.registerHistory(reg.id), rkeys.analytics(reg.id), rkeys.events(reg.id)]) void qc.invalidateQueries({ queryKey: key });
  };
  const editFields = fieldCols.map((c) => c.field as RegisterField);
  const canEditCell = (rec: RegisterRecord, c: Col) => canEdit && !!c.field && inlineEditable(c.field, rec);
  const startEdit = (id: string, fieldId: string) => { window.clearTimeout(clickTimer.current); setEdit({ id, fieldId }); };
  const endEdit = (rec: RegisterRecord, fieldId: string, move: -1 | 0 | 1) => {
    setEdit(move === 0 ? null : nextCell(rows, editFields, { id: rec.id, fieldId }, move));
    if (move === 0) requestAnimationFrame(() => document.querySelector<HTMLElement>(`tr[data-record="${rec.id}"]`)?.focus({ preventScroll: true }));
  };

  // Догрузка: последняя строка показалась в окне таблицы — берём следующую порцию. После ошибки — только кнопкой.
  const wrapRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLTableRowElement>(null);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    const tail = tailRef.current;
    if (!tail || !hasNextPage || isFetchingNextPage || isFetchNextPageError || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) void fetchNextPage(); }, { root: wrapRef.current, rootMargin: '300px' });
    io.observe(tail);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, rows.length]);
  const span = cols.length + (selectable ? 1 : 0);

  const exportFile = async () => {
    setBusy(true);
    try {
      const { blob, fileName } = await registersApi.exportFile(reg.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast(`Выгружено: ${fileName}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Не удалось выгрузить', 'error');
    } finally {
      setBusy(false);
    }
  };

  // Выгрузка реестра. Отчёт сканера backend не примет: его загружают в узел раздела «Уязвимости» (ADR-0029).
  // Адаптеры реестра активов (1.6.0): реестр сервисов → «Компоненты», отчёт KSC → «Хосты».
  // 1.8.0: отчёт INDIGO → «Результаты INDIGO».
  const adapter = reg.systemKey === 'asset_components' ? 'services' as const : reg.systemKey === 'asset_hosts' ? 'ksc' as const
    : reg.systemKey === 'awareness_results' ? 'indigo' as const : null;
  const ADAPTER_TEXT = {
    ksc: { button: 'Импорт отчёта KSC', file: 'Файл отчёта KSC', title: 'Отчёт о развёртывании защиты, о статусе антивирусных баз или о версиях программ — .xls из KSC как есть или .xlsx' },
    services: { button: 'Импорт реестра сервисов', file: 'Файл реестра сервисов', title: 'Форма реестра сервисов, лист «Список активов»' },
    indigo: { button: 'Импорт отчёта INDIGO', file: 'Файл отчёта INDIGO', title: 'Отчёт «Статистика по баллам». Откройте выгрузку INDIGO в Excel и сохраните как .xlsx' },
  } as const;
  const [refreshing, setRefreshing] = useState(false);
  const adapterRef = useRef<HTMLInputElement>(null);
  const onAdapterFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !adapter) return;
    setBusy(true);
    try {
      const p = await registersApi.previewAdapter(reg.id, adapter, file);
      setImportFile(null);
      setPreview(p);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось прочитать файл', 'error');
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const p = await registersApi.previewFile(reg.id, file);
      setImportFile(file);
      setPreview(p.records);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось прочитать файл', 'error');
    } finally {
      setBusy(false);
    }
  };

  const pinStyle = (i: number) => (i < lefts.length ? { left: lefts[i] } : undefined);
  const pinClass = (i: number) => (i < pin ? `pin${i === pin - 1 ? ' pin-last' : ''}` : undefined);

  return (
    <>
      <div className="io panel-b rec-io">
        <div className="row">
          {canEdit && (
            <>
              <button className="btn" type="button" onClick={() => fileRef.current?.click()} disabled={busy}>Импорт из Excel</button>
              <input ref={fileRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => void onFile(e)} aria-label="Файл импорта" />
              {adapter && (
                <>
                  <button className="btn" type="button" disabled={busy}
                    onClick={() => (adapter === 'ksc' && !kscGuideHidden() ? setKscGuide(true) : adapterRef.current?.click())}
                    title={ADAPTER_TEXT[adapter].title}>
                    {ADAPTER_TEXT[adapter].button}
                  </button>
                  <input ref={adapterRef} type="file" accept=".xls,.xml,.xlsx" hidden onChange={(e) => void onAdapterFile(e)}
                    aria-label={ADAPTER_TEXT[adapter].file} />
                  {adapter === 'ksc' && <button className="btn sm ghost" type="button" onClick={() => setKscGuide(true)}>Как загружать</button>}
                  {adapter === 'indigo' && (
                    <button className="btn" type="button" disabled={busy} onClick={() => setRefreshing(true)}
                      title="Сопоставить «Не сопоставлен» с сотрудниками, которые появились после загрузки">Обновить по сотрудникам…</button>
                  )}
                </>
              )}
            </>
          )}
          <button className="btn" type="button" onClick={() => void exportFile()} disabled={busy}>Экспорт в Excel</button>
          {hasFiles && <button className="btn" type="button" onClick={() => setZipOpen(true)}>Выгрузка для проверки</button>}
          <span className="hint">
            {isVulns ? 'Сканы и новые записи — в разделе «Уязвимости». ' : ''}
            Выгруженный файл после заполнения в ДИКТ обновляет записи по колонке ID. Перед применением — предпросмотр.
          </span>
          {canEdit && !archiveView && !isVulns && <button className="btn primary" type="button" onClick={() => setOpen('new')}>Новая запись</button>}
        </div>
      </div>
      <div className="rec-tools">
        <input className="inp" type="search" placeholder="Поиск по реестру" value={qInput} onChange={(e) => setQInput(e.target.value)} aria-label="Поиск по реестру" />
        <FloatingMenu label="Столбцы таблицы" title="Какие столбцы показывать" className="btn sm" role="group" button={<>Столбцы{hidden.length > 0 && ` · скрыто ${allCols.length - fieldCols.length}`}</>}>
          {(close) => (
            <>
              <div className="field-pin">
                <label className="hint" htmlFor="rec-pin">Закрепить столбцов</label>
                <Select id="rec-pin" className="inp" value={pin} onChange={(e) => changePin(Number(e.target.value))}>
                  {[0, 1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>{n === 0 ? 'нет' : `${n}: ${cols.slice(0, n).map((c) => c.label).join(', ')}`}</option>
                  ))}
                </Select>
              </div>
              <div className="float-scroll">
                {allCols.slice(1).map((c) => (
                  <label key={c.key} className="opt"><input type="checkbox" checked={!hidden.includes(c.key)}
                    onChange={() => setHidden(hidden.includes(c.key) ? hidden.filter((x) => x !== c.key) : [...hidden, c.key])} />{c.label}</label>
                ))}
              </div>
              <div className="row end">
                {hidden.length > 0 && <button type="button" className="btn ghost sm" onClick={() => setHidden([])}>Показать все</button>}
                <button type="button" className="btn sm" onClick={() => close()}>Готово</button>
              </div>
            </>
          )}
        </FloatingMenu>
        <button className={`btn sm${archiveView ? ' acc' : ''}`} type="button" aria-pressed={archiveView}
          title={archiveView ? 'Вернуться к действующим записям' : 'Записи в архиве: посмотреть и вернуть'} onClick={() => setArchiveView(!archiveView)}>
          {archiveView ? '← К записям' : 'Архив'}
        </button>
        {!archiveView && <label className="check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> С архивными</label>}
        <label className="check"><input type="checkbox" checked={withTasks} onChange={(e) => setWithTasks(e.target.checked)} /> С задачами</label>
        {dims.length > 0 && filterParts.length === 0 && (
          <span className="row nowrap field-filter">
            <Select className="inp sm-inp" value={dimField} onChange={(e) => setDimField(e.target.value)} aria-label="Фильтр: поле">
              <option value="">Фильтр по полю…</option>
              {dims.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </Select>
            {dimField && (
              <Select className="inp sm-inp" value="" onChange={(e) => setFieldFilter(dimField, e.target.value)} aria-label="Фильтр: значение">
                <option value="">— значение</option>
                {dims.find((f) => f.id === dimField)?.options.filter((o) => !o.archived).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </Select>
            )}
          </span>
        )}
        {filterParts.length > 0 && (
          <span className="chip acc rec-filter" data-testid="record-filter">
            Фильтр: {filterParts.join(' · ')}
            <button type="button" className="chip-x" aria-label="Снять фильтр" onClick={clearFilter}>×</button>
          </span>
        )}
        <span className="hint mono">{rows.length} из {total}</span>
      </div>
      {archiveView && <div className="panel-b hint archive-note">Архив реестра: записи не участвуют в сроках, автоматизациях и на дашборде. Отметьте нужные и нажмите «Вернуть выбранные».</div>}
      {nPicked > 0 && (
        <div className="bulk-bar" role="toolbar" aria-label="Действия с выбранными записями">
          <b>{picked.kind === 'filter' ? `Выбраны все по фильтру: ${nPicked}` : `Выбрано: ${nPicked}`}</b>
          {picked.kind === 'ids' && pageAllPicked && total > nPicked && (
            <button className="btn ghost sm" type="button" onClick={() => setPicked({ kind: 'filter', excluded: new Set() })}>Выбрать все {total} по фильтру</button>
          )}
          {canEdit && (archiveView
            ? <button className="btn sm" type="button" onClick={() => startBulk('restore')}>Вернуть выбранные</button>
            : <button className="btn sm" type="button" onClick={() => startBulk('archive')}>Архивировать выбранные</button>)}
          {canDelete && <button className="btn sm danger-t" type="button" onClick={() => startBulk('delete')}>Удалить выбранные</button>}
          <button className="btn ghost sm" type="button" onClick={() => setPicked(NOTHING)}>Снять выбор</button>
        </div>
      )}
      <div className="tbl-wrap recs-wrap" ref={wrapRef}>
        <table className="recs">
          <thead>
            <tr>
              {selectable && (
                <th scope="col" ref={boxRef} className="pin pick-col" style={{ left: 0 }}>
                  <input type="checkbox" aria-label="Выбрать все на странице" checked={pageAllPicked}
                    onChange={(e) => setPicked(pickPage(picked, pageIds, e.target.checked))} />
                </th>
              )}
              {cols.map((c, i) => {
                const canSort = sortable(c);
                const active = sort.key === c.key;
                return (
                  <th scope="col" key={c.key} ref={(el) => { headRefs.current[i] = el; }} className={[pinClass(i), isNumeric(c) ? 'num' : ''].filter(Boolean).join(' ') || undefined} style={pinStyle(i)}
                    aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                    <span className="th-in">
                      {canSort ? (
                        <button type="button" className={`th-sort${active ? ' on' : ''}`} onClick={() => sortBy(c)}>
                          {c.label}{active ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                        </button>
                      ) : <span className="th-sort">{c.label}</span>}
                      <FloatingMenu label={`Столбец «${c.label}»`} className="th-menu" button={<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3.5" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="8" cy="12.5" r="1.3" /></svg>}>
                        {(close) => {
                          const item = (label: string, act: () => void, off = false) => (
                            <button type="button" role="menuitem" className="opt" disabled={off} onClick={() => { close(); act(); }}>{label}</button>
                          );
                          return (
                            <>
                              {canSort && item('Сначала меньшие, А → Я', () => setSort({ key: c.key, dir: 'asc' }))}
                              {canSort && item('Сначала большие, Я → А', () => setSort({ key: c.key, dir: 'desc' }))}
                              {i < 4 && pin !== i + 1 && item('Закрепить до этого столбца', () => changePin(i + 1))}
                              {i < pin && item('Открепить столбцы', () => changePin(0))}
                              {c.field && !c.field.isTitle && c.key !== allCols[0]?.key && item('Скрыть столбец', () => setHidden([...hidden, c.key]))}
                            </>
                          );
                        }}
                      </FloatingMenu>
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {query.isPending && <SkeletonRows span={span} rows={8} />}
            {query.isError && rows.length === 0 && <ErrorRow span={span} message={query.error.message} onRetry={() => void query.refetch()} />}
            {query.isSuccess && rows.length === 0 && (
              <EmptyRow span={span}>
                {archiveView ? 'В архиве записей нет' : q || withTasks || filterParts.length ? 'Ничего не найдено' : 'Записей пока нет'}
                {!archiveView && (q || withTasks || filterParts.length > 0) && (
                  <button type="button" className="btn sm" onClick={() => { setQInput(''); setWithTasks(false); clearFilter(); }}>Сбросить условия</button>
                )}
              </EmptyRow>
            )}
            {rows.map((rec) => (
              <tr key={rec.id} data-record={rec.id} className={`rec-row${rec.closed ? ' closed' : ''}${rec.archived ? ' archived' : ''}${open === rec.id ? ' sel' : ''}`} tabIndex={0} aria-current={open === rec.id || undefined}
                title="Открыть карточку записи"
                onClick={(e) => {
                  window.clearTimeout(clickTimer.current);
                  if (e.detail > 1) return;
                  // Ячейку можно править двойным щелчком — ждём второй; остальные открывают карточку сразу.
                  if ((e.target as HTMLElement).closest('td')?.hasAttribute('data-edit')) clickTimer.current = window.setTimeout(() => setOpen(rec.id), DOUBLE_CLICK_MS);
                  else setOpen(rec.id);
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter') setOpen(rec.id);
                  const first = e.key === 'F2' && canEdit ? editFields.find((f) => inlineEditable(f, rec)) : undefined;
                  if (first) { e.preventDefault(); startEdit(rec.id, first.id); }
                }}>
                {selectable && (
                  // Щелчок по галочке не открывает карточку.
                  <td className="pin pick-col" style={{ left: 0 }} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Выбрать запись ${rec.number}`} checked={isPicked(picked, rec.id)}
                      onChange={() => setPicked(togglePicked(picked, rec.id))} />
                  </td>
                )}
                {cols.map((c, i) => {
                  const editable = canEditCell(rec, c);
                  const editing = editable && edit?.id === rec.id && edit.fieldId === c.key;
                  return (
                    <td key={c.key} style={pinStyle(i)} data-edit={editable ? '' : undefined}
                      className={[pinClass(i), isNumeric(c) ? 'num' : '', editing ? 'editing' : ''].filter(Boolean).join(' ') || undefined}
                      title={editable && !editing ? 'Щелчок — карточка, двойной щелчок — правка' : undefined}
                      onDoubleClick={editable && !editing ? () => startEdit(rec.id, c.key) : undefined}>
                      {editing
                        ? <CellEditor key={`${rec.id}:${c.key}`} reg={reg} rec={rec} field={c.field as RegisterField} onSaved={onCellSaved} onClose={(move) => endEdit(rec, c.key, move)} />
                        : <Cell rec={rec} col={c} refs={letterField ? letterRefs : undefined} />}
                    </td>
                  );
                })}
              </tr>
            ))}
            {isFetchingNextPage && <SkeletonRows span={span} rows={3} />}
            {isFetchNextPageError && <ErrorRow span={span} message={query.error?.message ?? 'Не удалось загрузить записи'} onRetry={() => void fetchNextPage()} />}
            {hasNextPage && !isFetchingNextPage && !isFetchNextPageError && <tr ref={tailRef} className="tail-row" aria-hidden="true"><td colSpan={span} /></tr>}
          </tbody>
        </table>
      </div>
      {hasNextPage && (
        <div className="panel-b rec-more"><button className="btn sm" type="button" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>Показать ещё</button></div>
      )}
      {open && <RecordDrawer key={open} reg={reg} recordId={open === 'new' ? null : open} canEdit={canEdit} canDelete={canDelete} onClose={() => setOpen(null)} onCreated={(id) => setOpen(id, true)} />}
      {kscGuide && <KscGuide onPick={() => adapterRef.current?.click()} onClose={() => setKscGuide(false)} />}
      {refreshing && <RefreshDialog reg={reg} onClose={() => setRefreshing(false)} />}
      {preview && <ImportDialog reg={reg} preview={preview} file={importFile} onClose={() => setPreview(null)} />}
      {zipOpen && <ExportZipDialog reg={reg} onClose={() => setZipOpen(false)} />}
      {bulk && <BulkDialog reg={reg} mode={bulk.mode} selection={bulk.selection} onClose={() => setBulk(null)} onDone={() => { setBulk(null); setPicked(NOTHING); }} />}
    </>
  );
}
