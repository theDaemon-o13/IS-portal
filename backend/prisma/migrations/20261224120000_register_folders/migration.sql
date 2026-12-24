-- ADR-0060: раздел «Другие» — папки реестров.
-- Влияние на данные: новая пустая таблица register_folders и пустая колонка registers.folder_id; существующие строки:
-- изменено 0, удалено 0. После обновления все реестры без папки.
-- Откат на 1.18.2 без отката базы: старый код таблицу и колонку не читает, раскладка по папкам сохраняется.

-- CreateTable
CREATE TABLE "register_folders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "parent_id" UUID,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "register_folders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "register_folders_parent_check" CHECK ("parent_id" <> "id")
);

-- AlterTable
ALTER TABLE "registers" ADD COLUMN "folder_id" UUID;

-- CreateIndex
CREATE INDEX "register_folders_parent_id_idx" ON "register_folders"("parent_id");

-- Одно название среди соседей (без учёта регистра); проверку с понятной ошибкой делает backend.
CREATE UNIQUE INDEX "register_folders_name_key" ON "register_folders"
  (COALESCE("parent_id", '00000000-0000-0000-0000-000000000000'::uuid), lower("name")) WHERE "deleted_at" IS NULL;

-- CreateIndex
CREATE INDEX "registers_folder_id_idx" ON "registers"("folder_id");

-- AddForeignKey
ALTER TABLE "register_folders" ADD CONSTRAINT "register_folders_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "register_folders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "register_folders" ADD CONSTRAINT "register_folders_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registers" ADD CONSTRAINT "registers_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "register_folders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Системные реестры — всегда в ветке «Системные», в папки не кладутся.
ALTER TABLE "registers" ADD CONSTRAINT "registers_system_folder_check" CHECK ("system_key" IS NULL OR "folder_id" IS NULL);
