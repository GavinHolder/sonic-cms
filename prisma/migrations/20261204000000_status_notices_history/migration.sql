-- Network status history (paged lists, search and filters).
-- One new column and four indexes on status_notices; no data is changed or removed.
-- Generated with `prisma migrate diff` (schema to schema); the only edits are
-- IF NOT EXISTS, so it is safe to run again and the later `prisma db push` finds
-- nothing to change.
--
-- "searchText" starts empty on existing rows. The application fills it on the
-- next write to a notice and, for older notices, the first time someone searches
-- the history (lib/status-history-server.ts), so the text is worked out by one
-- function only (noticeSearchText in lib/status-notices-rows.ts).

-- AlterTable
ALTER TABLE "status_notices" ADD COLUMN IF NOT EXISTS "searchText" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_notices_createdAt_idx" ON "status_notices"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_notices_category_createdAt_idx" ON "status_notices"("category", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_notices_resolvedAt_idx" ON "status_notices"("resolvedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_notices_services_idx" ON "status_notices" USING GIN ("services");
