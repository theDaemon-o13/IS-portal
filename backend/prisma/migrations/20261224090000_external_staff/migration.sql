-- ADR-0060: справочник «Сотрудники других структур» — структура и должность у значения справочника.
-- Влияние на данные: существующие строки не меняются (изменено 0 строк). Добавляются две пустые колонки
-- catalog_items.org_unit и catalog_items.position; сам справочник (одна строка в catalogs) создаёт seed.
-- Уникальность значения в справочнике (частичный индекс) пересоздаётся: у сотрудников других структур повтор — пара
-- «ФИО + структура» (однофамильцы допустимы), у остальных справочников правило прежнее.
-- Откат на 1.18.2 без отката базы: старый код колонки не читает и не пишет (новые строки — NULL), поле показывает
-- как «Значение справочника» с одним ФИО.

-- AlterTable
ALTER TABLE "catalog_items" ADD COLUMN     "org_unit" TEXT,
ADD COLUMN     "position" TEXT;

-- Дополнение вручную: частичные уникальные индексы (Prisma их не описывает).
DROP INDEX "catalog_items_value_uq";
CREATE UNIQUE INDEX "catalog_items_value_uq" ON "catalog_items" ("catalog_code", lower("value"))
  WHERE "deleted_at" IS NULL AND "catalog_code" <> 'external_staff';
CREATE UNIQUE INDEX "catalog_items_staff_uq" ON "catalog_items" (lower("value"), lower(coalesce("org_unit", '')))
  WHERE "deleted_at" IS NULL AND "catalog_code" = 'external_staff';
