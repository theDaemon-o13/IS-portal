-- 1.17.0, ADR-0057: причина архивации автозадач, файлы в задачах, индексы доски и списка.
-- Влияние на данные: существующие строки не меняются (изменено 0 строк). Добавляются пустые колонки
-- tasks.archive_reason и tasks.replaced_by_id, пустая таблица task_files и индексы на tasks и task_files;
-- функция file_active_refs заменяется (добавлено одно слагаемое — task_files), иначе часовая очистка через сутки
-- помечала бы вложения задач удалёнными.
-- Откат на 1.16.0 без отката базы: старый код новые колонки и таблицу не читает и не пишет, INSERT в tasks проходит
-- (колонки NULL), функцию только вызывает — вложения, приложенные в 1.17.0, остаются целы.

-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "archive_reason" TEXT,
ADD COLUMN     "replaced_by_id" UUID;

-- CreateTable
CREATE TABLE "task_files" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "task_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "comment_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by" UUID,
    "removed_at" TIMESTAMPTZ(3),

    CONSTRAINT "task_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "task_files_task_id_idx" ON "task_files"("task_id");

-- CreateIndex
CREATE INDEX "task_files_file_id_idx" ON "task_files"("file_id");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_replaced_by_id_fkey" FOREIGN KEY ("replaced_by_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_files" ADD CONSTRAINT "task_files_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_files" ADD CONSTRAINT "task_files_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_files" ADD CONSTRAINT "task_files_comment_id_fkey" FOREIGN KEY ("comment_id") REFERENCES "task_comments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_files" ADD CONSTRAINT "task_files_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_files" ADD CONSTRAINT "task_files_removed_by_fkey" FOREIGN KEY ("removed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------- ниже — написано вручную

-- Причина — код из списка (подписи в коде), ссылка на замену — ровно у replaced. Причина не требует archived_at:
-- 1.16.0 после отката возвращает задачу из архива, не зная о причине; показывается она только у архивной.
ALTER TABLE "tasks"
  ADD CONSTRAINT "tasks_archive_reason_check" CHECK (
    "archive_reason" IS NULL OR "archive_reason" IN ('replaced', 'record_closed', 'record_archived', 'cleanup_duplicate')
  ),
  ADD CONSTRAINT "tasks_replaced_check" CHECK (
    ("replaced_by_id" IS NOT NULL) = ("archive_reason" IS NOT DISTINCT FROM 'replaced')
    AND "replaced_by_id" IS DISTINCT FROM "id"
  );

-- Снятый файл — кто и когда, оба или ни одного. Один действующий файл на задачу — один раз.
ALTER TABLE "task_files"
  ADD CONSTRAINT "task_files_removed_check" CHECK (("removed_at" IS NULL) = ("removed_by" IS NULL));
CREATE UNIQUE INDEX "task_files_active_uq" ON "task_files" ("task_id", "file_id") WHERE "removed_at" IS NULL;
CREATE INDEX "task_files_comment_id_idx" ON "task_files" ("comment_id") WHERE "comment_id" IS NOT NULL;

-- Строки не удаляются; меняются только removed_at и removed_by, один раз (как evidence_files).
CREATE FUNCTION task_files_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."removed_at" IS NULL AND NEW."removed_at" IS NOT NULL
     AND (NEW."id", NEW."task_id", NEW."file_id", NEW."comment_id", NEW."created_by", NEW."created_at")
         IS NOT DISTINCT FROM
         (OLD."id", OLD."task_id", OLD."file_id", OLD."comment_id", OLD."created_by", OLD."created_at") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'task_files: связь с файлом только отмечается снятой (% запрещён)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER task_files_guard
  BEFORE UPDATE OR DELETE ON "task_files"
  FOR EACH ROW EXECUTE FUNCTION task_files_guard();

CREATE TRIGGER task_files_no_truncate
  BEFORE TRUNCATE ON "task_files"
  FOR EACH STATEMENT EXECUTE FUNCTION task_files_guard();

-- SELECT, INSERT, UPDATE роль приложения получает через ALTER DEFAULT PRIVILEGES (db/init/01-app-role.sh).
REVOKE DELETE, TRUNCATE ON "task_files" FROM ibportal_app;

-- Действующие ссылки на файл: прежние 13 слагаемых (20261217090100_duty_file_refs) и файлы задач.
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
       + (SELECT count(*) FROM "public"."duty_schedules" WHERE "scan_file_id" = f OR "source_file_id" = f)
       + (SELECT count(*) FROM "public"."task_files" WHERE "file_id" = f AND "removed_at" IS NULL);
$$;

-- Доска, список и поиск активных автозадач записи. Таблица небольшая (на проде ~3 900 строк) — CONCURRENTLY не нужен.
CREATE INDEX "tasks_open_status_due_idx" ON "tasks" ("status_id", "due_date", "number")
  WHERE "deleted_at" IS NULL AND "archived_at" IS NULL;
CREATE INDEX "tasks_open_category_idx" ON "tasks" ("category_id")
  WHERE "deleted_at" IS NULL AND "archived_at" IS NULL;
CREATE INDEX "tasks_done_completed_idx" ON "tasks" ("completed_at")
  WHERE "deleted_at" IS NULL AND "archived_at" IS NULL AND "completed_at" IS NOT NULL;
CREATE INDEX "tasks_auto_record_active_idx" ON "tasks" ("record_id", "automation_id")
  WHERE "automation_id" IS NOT NULL AND "completed_at" IS NULL AND "archived_at" IS NULL AND "deleted_at" IS NULL;
