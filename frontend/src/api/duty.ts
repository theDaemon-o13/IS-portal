// Дежурство SOC (1.15.0, ADR-0054, docs/specs/duty.md). Типы — из OpenAPI.
import { request } from './client';
import type { paths } from './generated/schema';
import type { JsonOf } from './client';

type Res<P extends keyof paths, M extends keyof paths[P], S extends number = 200> =
  paths[P][M] extends { responses: infer R } ? (S extends keyof R ? JsonOf<R[S]> : never) : never;
type Body<P extends keyof paths, M extends keyof paths[P]> =
  paths[P][M] extends { requestBody?: infer B } ? JsonOf<NonNullable<B>> : never;

export type SeriesList = Res<'/api/v1/duty/schedules', 'get'>;
export type Series = SeriesList['items'][number];
export type Schedule = Res<'/api/v1/duty/schedules/{id}', 'get'>;
export type ScheduleStatus = Schedule['status'];
export type DutyShift = Schedule['shifts'][number];
export type DutyCell = Schedule['cells'][number];
export type DutyMember = Schedule['members'][number];
export type DutyIssue = Schedule['checks']['issues'][number];
export type DutyNow = Res<'/api/v1/duty/now', 'get'>;
export type OnDuty = DutyNow['current'][number];
export type MyDuty = Res<'/api/v1/duty/my', 'get'>;
export type Substitution = Schedule['substitutions'][number];
export type Substitutes = Res<'/api/v1/duty/schedules/{id}/substitutes', 'get'>;
export type Candidates = Res<'/api/v1/duty/schedules/{id}/candidates', 'get'>;
export type ScheduleDiff = Res<'/api/v1/duty/schedules/{id}/diff', 'get'>;
export type Wizard = Res<'/api/v1/duty/wizard', 'get'>;
export type WizardPreviewBody = Body<'/api/v1/duty/wizard/preview', 'post'>;
export type WizardPreview = Res<'/api/v1/duty/wizard/preview', 'post'>;
export type CreateBody = Body<'/api/v1/duty/schedules', 'post'>;
export type DutySettings = Res<'/api/v1/duty/settings', 'get'>;
export type DutyTemplates = Res<'/api/v1/duty/templates', 'get'>;
export type ShiftTypes = Res<'/api/v1/duty/shift-types', 'get'>;
export type ShiftType = ShiftTypes['items'][number];
export type RefillResult = Res<'/api/v1/duty/schedules/{id}/refill', 'post'>;
export type ImportPreview = Res<'/api/v1/duty/import/preview', 'post'>;
export type ImportBody = Body<'/api/v1/duty/import', 'post'>;

export const dkeys = {
  all: ['duty'] as const,
  series: ['duty', 'series'] as const,
  schedule: (id: string) => ['duty', 'schedule', id] as const,
  now: ['duty', 'now'] as const,
  my: ['duty', 'my'] as const,
  diff: (id: string) => ['duty', 'diff', id] as const,
  candidates: (id: string, date: string, shiftId: string) => ['duty', 'candidates', id, date, shiftId] as const,
  substitutes: (id: string, date: string, shiftId: string, from: string) => ['duty', 'substitutes', id, date, shiftId, from] as const,
  wizard: (start: string) => ['duty', 'wizard', start] as const,
  settings: ['duty', 'settings'] as const,
  templates: (archived: boolean) => ['duty', 'templates', archived] as const,
  shiftTypes: ['duty', 'shift-types'] as const,
};

const base = '/api/v1/duty';
export const dutyApi = {
  series: () => request<SeriesList>('GET', `${base}/schedules`),
  schedule: (id: string) => request<Schedule>('GET', `${base}/schedules/${id}`),
  now: () => request<DutyNow>('GET', `${base}/now`),
  my: () => request<MyDuty>('GET', `${base}/my`),
  diff: (id: string) => request<ScheduleDiff>('GET', `${base}/schedules/${id}/diff`),
  ack: (id: string) => request<Schedule>('POST', `${base}/schedules/${id}/ack`),
  wizard: (periodStart?: string) => request<Wizard>('GET', `${base}/wizard${periodStart ? `?periodStart=${periodStart}` : ''}`),
  wizardPreview: (body: WizardPreviewBody) => request<WizardPreview>('POST', `${base}/wizard/preview`, body),
  create: (body: CreateBody) => request<Schedule>('POST', `${base}/schedules`, body),
  setCell: (id: string, body: Body<'/api/v1/duty/schedules/{id}/cells', 'put'>) => request<Schedule>('PUT', `${base}/schedules/${id}/cells`, body),
  addAbsence: (id: string, body: Body<'/api/v1/duty/schedules/{id}/absences', 'post'>) =>
    request<Res<'/api/v1/duty/schedules/{id}/absences', 'post'>>('POST', `${base}/schedules/${id}/absences`, body),
  removeAbsence: (id: string, absenceId: string, version: number) => request<Schedule>('POST', `${base}/schedules/${id}/absences/${absenceId}/remove`, { version }),
  setMembers: (id: string, body: Body<'/api/v1/duty/schedules/{id}/members', 'put'>) => request<Schedule>('PUT', `${base}/schedules/${id}/members`, body),
  updateHeader: (id: string, body: Body<'/api/v1/duty/schedules/{id}', 'patch'>) => request<Schedule>('PATCH', `${base}/schedules/${id}`, body),
  refill: (id: string, apply: boolean, version: number) => request<RefillResult>('POST', `${base}/schedules/${id}/refill`, { apply, version }),
  candidates: (id: string, date: string, shiftId: string) => request<Candidates>('GET', `${base}/schedules/${id}/candidates?date=${date}&shiftId=${shiftId}`),
  substitutes: (id: string, date: string, shiftId: string, fromUserId: string) =>
    request<Substitutes>('GET', `${base}/schedules/${id}/substitutes?date=${date}&shiftId=${shiftId}&fromUserId=${fromUserId}`),
  substitute: (id: string, body: Body<'/api/v1/duty/schedules/{id}/substitutions', 'post'>) => request<Schedule>('POST', `${base}/schedules/${id}/substitutions`, body),
  cancelSubstitution: (id: string, reason: string) => request<Schedule>('POST', `${base}/substitutions/${id}/cancel`, { reason }),
  archive: (id: string, version: number) => request<{ ok: boolean }>('POST', `${base}/schedules/${id}/archive`, { version }),
  submit: (id: string, version: number, comment: string) => request<Schedule>('POST', `${base}/schedules/${id}/submit`, { version, comment }),
  returnToDraft: (id: string, version: number, comment: string) => request<Schedule>('POST', `${base}/schedules/${id}/return`, { version, comment }),
  approve: (id: string, body: Body<'/api/v1/duty/schedules/{id}/approve', 'post'>) =>
    request<Res<'/api/v1/duty/schedules/{id}/approve', 'post'>>('POST', `${base}/schedules/${id}/approve`, body),
  amend: (id: string, version: number, reason: string) =>
    request<Res<'/api/v1/duty/schedules/{id}/amend', 'post'>>('POST', `${base}/schedules/${id}/amend`, { version, reason }),
  scan: (id: string, version: number, fileId: string) => request<Schedule>('POST', `${base}/schedules/${id}/scan`, { version, fileId }),
  revise: (id: string, version: number) => request<Schedule>('POST', `${base}/schedules/${id}/revise`, { version }),
  importPreview: (fileId: string) => request<ImportPreview>('POST', `${base}/import/preview`, { fileId }),
  importApply: (body: ImportBody) => request<Schedule>('POST', `${base}/import`, body),
  settings: () => request<DutySettings>('GET', `${base}/settings`),
  setForm: (body: Body<'/api/v1/duty/settings/form', 'put'>) => request<DutySettings>('PUT', `${base}/settings/form`, body),
  setRules: (body: Body<'/api/v1/duty/settings/rules', 'put'>) => request<DutySettings>('PUT', `${base}/settings/rules`, body),
  templates: (archived = false) => request<DutyTemplates>('GET', `${base}/templates${archived ? '?archived=true' : ''}`),
  createTemplate: (body: Body<'/api/v1/duty/templates', 'post'>) => request<{ id: string }>('POST', `${base}/templates`, body),
  updateTemplate: (id: string, body: Body<'/api/v1/duty/templates/{id}', 'patch'>) => request<DutyTemplates>('PATCH', `${base}/templates/${id}`, body),
  shiftTypes: () => request<ShiftTypes>('GET', `${base}/shift-types`),
  createShiftType: (body: Body<'/api/v1/duty/shift-types', 'post'>) => request<{ id: string }>('POST', `${base}/shift-types`, body),
  updateShiftType: (id: string, body: Body<'/api/v1/duty/shift-types/{id}', 'patch'>) => request<ShiftTypes>('PATCH', `${base}/shift-types/${id}`, body),
  /** Ссылки на выгрузки (скачивание браузером). */
  formUrl: (id: string) => `${base}/schedules/${id}/export/form.xlsx`,
  analysisUrl: (id: string) => `${base}/schedules/${id}/export/analysis.xlsx`,
};
