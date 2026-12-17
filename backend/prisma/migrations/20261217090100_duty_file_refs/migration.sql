-- 1.15.0, ADR-0054: файлы графиков дежурств (скан подписанного и исходный файл импорта) — действующие ссылки.
-- Без этого фоновая очистка через сутки помечала бы их удалёнными (files/links.ts).
-- Влияние на данные: функция file_active_refs заменяется (добавлено одно слагаемое); строки не меняются (0 изменённых).
-- Откат на 1.14.0 без отката базы: старый код функцию только вызывает, лишнее слагаемое ему не мешает.

CREATE OR REPLACE FUNCTION file_active_refs(f uuid) RETURNS bigint
LANGUAGE sql VOLATILE AS $$
  SELECT (SELECT count(*) FROM "public"."register_decisions" WHERE "file_id" = f)
       + (SELECT count(*) FROM "public"."document_versions" WHERE "pdf_file_id" = f OR "source_docx_file_id" = f)
       + (SELECT count(*) FROM "public"."document_translations" WHERE "source_docx_file_id" = f OR "signed_pdf_file_id" = f)
       + (SELECT count(*) FROM "public"."evidence_files" WHERE "file_id" = f AND "removed_at" IS NULL)
       + (SELECT count(*) FROM "public"."register_record_files" WHERE "file_id" = f AND "removed_at" IS NULL)
       + (SELECT count(*) FROM "public"."register_imports" WHERE "file_id" = f)
       + (SELECT count(*) FROM "public"."document_files" WHERE "file_id" = f AND "removed_at" IS NULL)
       + (SELECT count(*) FROM "public"."document_approvals" WHERE "file_id" = f)
       + (SELECT count(*) FROM "public"."vuln_scans" WHERE "file_id" = f OR "handover_file_id" = f)
       + (SELECT count(*) FROM "public"."vuln_extensions" WHERE "basis_file_id" = f)
       + (SELECT count(*) FROM "public"."awareness_layout" WHERE "logo_file_id" = f)
       + (SELECT count(*) FROM "public"."awareness_letter_exports" WHERE "file_id" = f)
       + (SELECT count(*) FROM "public"."duty_schedules" WHERE "scan_file_id" = f OR "source_file_id" = f);
$$;
