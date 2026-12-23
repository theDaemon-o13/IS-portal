// Запросы раздела «Отчёты» (1.18.0). Типы — из сгенерированной схемы OpenAPI. Файлы отчёта грузятся сразу в отчёт, а не
// через /files: файл аудита не бывает «ничьим» и виден только тем, кому открыт отчёт.
import { request, type JsonOf } from './client';
import { uploadTracked } from './files';
import type { paths } from './generated/schema';

type Res<P extends keyof paths, M extends keyof paths[P], S extends number = 200> = paths[P][M] extends { responses: infer R }
  ? S extends keyof R ? JsonOf<R[S]> : never
  : never;
type Body<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends { requestBody?: infer B } ? JsonOf<NonNullable<B>> : never;

export type ReportPage = Res<'/api/v1/reports', 'get'>;
export type ReportRow = ReportPage['items'][number];
export type ReportType = ReportRow['type'];
export type Report = Res<'/api/v1/reports/{id}', 'get'>;
export type ReportOptions = Res<'/api/v1/reports/options', 'get'>;
export type NewReport = Body<'/api/v1/reports', 'post'>;
export type ReportPatch = Body<'/api/v1/reports/{id}', 'patch'>;
type Person = { id: string; fullName: string };

export interface ReportQuery { type?: ReportType; status?: 'draft' | 'final'; from?: string; to?: string; authorId?: string; q?: string; archived?: boolean }

const BASE = '/api/v1/reports';
export function reportQs(q: ReportQuery, cursor?: string): string {
  const p = new URLSearchParams({ limit: '50' });
  for (const k of ['type', 'status', 'from', 'to', 'authorId'] as const) { const v = q[k]; if (v) p.set(k, v); }
  if (q.q?.trim()) p.set('q', q.q.trim());
  if (q.archived) p.set('archived', '1');
  if (cursor) p.set('cursor', cursor);
  return p.toString();
}

export const reportsApi = {
  list: (q: ReportQuery, cursor?: string) => request<ReportPage>('GET', `${BASE}?${reportQs(q, cursor)}`),
  options: () => request<ReportOptions>('GET', `${BASE}/options`),
  duty: (date: string, shiftTypeId: string) => request<{ user: Person | null }>('GET', `${BASE}/duty?date=${date}&shiftTypeId=${shiftTypeId}`),
  candidates: () => request<{ items: Person[] }>('GET', `${BASE}/viewer-candidates`),
  get: (id: string) => request<Report>('GET', `${BASE}/${id}`),
  create: (body: NewReport) => request<Report>('POST', BASE, body),
  update: (id: string, body: ReportPatch) => request<Report>('PATCH', `${BASE}/${id}`, body),
  remove: (id: string, version: number) => request<{ openId: string | null }>('DELETE', `${BASE}/${id}?version=${version}`),
  finalize: (id: string, version: number) => request<Report>('POST', `${BASE}/${id}/finalize`, { version }),
  newVersion: (id: string, version: number, comment: string) => request<Report>('POST', `${BASE}/${id}/versions`, { version, comment }),
  archive: (id: string, version: number, archived: boolean) => request<Report>('POST', `${BASE}/${id}/archive`, { version, archived }),
  upload: (id: string) => (file: File, onProgress: (percent: number) => void, signal: AbortSignal) => uploadTracked<Report>(file, onProgress, signal, `${BASE}/${id}/files`),
  removeFile: (id: string, linkId: string) => request<Report>('DELETE', `${BASE}/${id}/files/${linkId}`),
  grant: (id: string, userIds: string[]) => request<Report>('POST', `${BASE}/${id}/viewers`, { userIds }),
  revoke: (id: string, userId: string) => request<Report>('DELETE', `${BASE}/${id}/viewers/${userId}`),
};

export const repKeys = {
  all: ['reports'] as const,
  list: (q: ReportQuery) => ['reports', 'list', q] as const,
  detail: (id: string) => ['reports', 'detail', id] as const,
  options: ['reports', 'options'] as const,
  candidates: ['reports', 'candidates'] as const,
};
