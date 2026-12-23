-- 1.18.0, ADR-0059: раздел «Отчёты» — версии отчётов, файлы и поимённый доступ к отчётам аудита и регулятору.
-- Влияние на данные: три новые пустые таблицы (reports, report_files, report_viewers), их индексы и триггеры;
-- функция file_active_refs заменяется (добавлено одно слагаемое — report_files). Существующие строки: изменено 0,
-- удалено 0. Автозадачи не меняются.
-- Откат на 1.16.0 и 1.17.0 без отката базы: старый код таблиц не читает, функцию только вызывает — файлы отчётов целы.

-- CreateTable
CREATE TABLE "reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "number" SERIAL NOT NULL,
    "series_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL DEFAULT 1,
    "previous_id" UUID,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "shift_type_id" UUID,
    "shift_name" TEXT,
    "duty_user_id" UUID,
    "details" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "change_comment" TEXT NOT NULL DEFAULT '',
    "onlyoffice_url" TEXT NOT NULL DEFAULT '',
    "letter_subject" TEXT NOT NULL DEFAULT '',
    "letter_to" TEXT NOT NULL DEFAULT '',
    "letter_number" TEXT NOT NULL DEFAULT '',
    "letter_on" DATE,
    "letter_body" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "finalized_by" UUID,
    "finalized_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_files" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "report_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'attachment',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by" UUID,
    "removed_at" TIMESTAMPTZ(3),

    CONSTRAINT "report_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_viewers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "series_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "granted_by" UUID NOT NULL,
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_by" UUID,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "report_viewers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "reports_number_key" ON "reports"("number");

-- CreateIndex
CREATE INDEX "report_files_file_id_idx" ON "report_files"("file_id");

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_previous_id_fkey" FOREIGN KEY ("previous_id") REFERENCES "reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_shift_type_id_fkey" FOREIGN KEY ("shift_type_id") REFERENCES "duty_shift_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_duty_user_id_fkey" FOREIGN KEY ("duty_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_finalized_by_fkey" FOREIGN KEY ("finalized_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_files" ADD CONSTRAINT "report_files_removed_by_fkey" FOREIGN KEY ("removed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_viewers" ADD CONSTRAINT "report_viewers_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "reports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_viewers" ADD CONSTRAINT "report_viewers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_viewers" ADD CONSTRAINT "report_viewers_granted_by_fkey" FOREIGN KEY ("granted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_viewers" ADD CONSTRAINT "report_viewers_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Ограничения
ALTER TABLE "reports"
  ADD CONSTRAINT "reports_type_check" CHECK ("type" IN ('soc_shift', 'quarterly', 'audit', 'risk', 'regulator')),
  ADD CONSTRAINT "reports_status_check" CHECK ("status" IN ('draft', 'final', 'superseded')),
  ADD CONSTRAINT "reports_series_check" CHECK (("version_no" = 1) = ("series_id" = "id")),
  ADD CONSTRAINT "reports_details_check" CHECK (jsonb_typeof("details") = 'object'),
  ADD CONSTRAINT "reports_period_check" CHECK ("period_end" >= "period_start"),
  ADD CONSTRAINT "reports_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 300),
  ADD CONSTRAINT "reports_shift_check" CHECK (("type" = 'soc_shift') = ("shift_type_id" IS NOT NULL AND "shift_name" IS NOT NULL)),
  ADD CONSTRAINT "reports_shift_day_check" CHECK ("type" <> 'soc_shift' OR "period_start" = "period_end"),
  ADD CONSTRAINT "reports_final_check" CHECK (("status" = 'draft') = ("finalized_at" IS NULL)),
  ADD CONSTRAINT "reports_final_by_check" CHECK (("finalized_at" IS NULL) = ("finalized_by" IS NULL)),
  ADD CONSTRAINT "reports_deleted_check" CHECK ("deleted_at" IS NULL OR "status" = 'draft');
ALTER TABLE "report_files"
  ADD CONSTRAINT "report_files_kind_check" CHECK ("kind" IN ('attachment', 'letter')),
  ADD CONSTRAINT "report_files_removed_check" CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));
ALTER TABLE "report_viewers"
  ADD CONSTRAINT "report_viewers_revoked_check" CHECK (("revoked_at" IS NULL) = ("revoked_by" IS NULL));

-- Частичные индексы (в schema.prisma их нет)
CREATE UNIQUE INDEX "reports_series_version_uq" ON "reports" ("series_id", "version_no") WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "reports_series_draft_uq" ON "reports" ("series_id") WHERE "status" = 'draft' AND "deleted_at" IS NULL;
CREATE UNIQUE INDEX "reports_series_final_uq" ON "reports" ("series_id") WHERE "status" = 'final';
CREATE UNIQUE INDEX "reports_shift_uq" ON "reports" ("period_start", "shift_type_id")
  WHERE "type" = 'soc_shift' AND "version_no" = 1 AND "deleted_at" IS NULL;
CREATE INDEX "reports_list_idx" ON "reports" ("type", "period_end" DESC, "number" DESC) WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "report_files_active_uq" ON "report_files" ("report_id", "file_id") WHERE "removed_at" IS NULL;
CREATE UNIQUE INDEX "report_viewers_active_uq" ON "report_viewers" ("series_id", "user_id") WHERE "revoked_at" IS NULL;
CREATE INDEX "report_viewers_user_idx" ON "report_viewers" ("user_id") WHERE "revoked_at" IS NULL;

CREATE FUNCTION "report_viewers_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'report viewer cannot be deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL
      OR to_jsonb(NEW) - ARRAY['revoked_at', 'revoked_by'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['revoked_at', 'revoked_by'] THEN
    RAISE EXCEPTION 'report viewer: only a single revoke is allowed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "report_viewers_guard" BEFORE UPDATE OR DELETE ON "report_viewers"
  FOR EACH ROW EXECUTE FUNCTION "report_viewers_guard"();

-- Тип, номер, серия и автор не меняются никогда. Готовый отчёт не меняется: разрешены только final → superseded, архив и служебные version / updated_at.
CREATE FUNCTION "reports_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'report % cannot be deleted', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.type <> OLD.type OR NEW.number <> OLD.number OR NEW.series_id <> OLD.series_id
      OR NEW.version_no <> OLD.version_no OR NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'report %: type, number, series and author are fixed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'superseded' THEN
    RAISE EXCEPTION 'report % is a draft: cannot be superseded', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND (
       to_jsonb(NEW) - ARRAY['status', 'archived_at', 'version', 'updated_at']
         IS DISTINCT FROM to_jsonb(OLD) - ARRAY['status', 'archived_at', 'version', 'updated_at']
    OR NOT (NEW.status = OLD.status OR (OLD.status = 'final' AND NEW.status = 'superseded'))) THEN
    RAISE EXCEPTION 'report % is %: content is frozen', OLD.id, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "reports_guard" BEFORE UPDATE OR DELETE ON "reports"
  FOR EACH ROW EXECUTE FUNCTION "reports_guard"();

-- Файлы: привязка и снятие — только у черновика; снятие один раз; строка не удаляется.
CREATE FUNCTION "report_files_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'report file cannot be deleted' USING ERRCODE = 'check_violation';
  END IF;
  SELECT status INTO st FROM "public"."reports" WHERE id = NEW.report_id FOR SHARE;
  IF st IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'report % is not a draft', NEW.report_id USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.removed_at IS NOT NULL
      OR to_jsonb(NEW) - ARRAY['removed_at', 'removed_by'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['removed_at', 'removed_by']) THEN
    RAISE EXCEPTION 'report file: only a single removal is allowed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "report_files_guard" BEFORE INSERT OR UPDATE OR DELETE ON "report_files"
  FOR EACH ROW EXECUTE FUNCTION "report_files_guard"();

-- К отчёту нельзя приложить файл, уже помеченный удалённым (как task_files_file_alive).
CREATE TRIGGER "report_files_file_alive" BEFORE INSERT ON "report_files"
  FOR EACH ROW EXECUTE FUNCTION file_ref_alive();

-- Полное тело последней версии плюс новое слагаемое.
CREATE OR REPLACE FUNCTION file_active_refs(f uuid) RETURNS bigint LANGUAGE sql VOLATILE AS $$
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
       + (SELECT count(*) FROM "public"."duty_schedules" WHERE "scan_file_id" = f OR "source_file_id" = f)
       + (SELECT count(*) FROM "public"."task_files" WHERE "file_id" = f AND "removed_at" IS NULL)   -- из 1.17.0
       + (SELECT count(*) FROM "public"."report_files" WHERE "file_id" = f AND "removed_at" IS NULL);
$$;
