-- Photos on network status messages.
-- One new table, three indexes, one unique index and one foreign key; no existing
-- table, column or row is changed or removed. An image that does not know this
-- table simply never reads it.
-- Generated with `prisma migrate diff` (schema to schema); the only edits are
-- IF NOT EXISTS and the guard around the foreign key, so it is safe to run again
-- and the later `prisma db push` finds nothing to change.
--
-- A row is one uploaded photo: pending while "noticeId" is NULL, attached once a
-- message claims it, detached when it is taken off the message again. Rows are
-- never deleted; "expiredAt" marks a pending upload whose files were removed.

-- CreateTable
CREATE TABLE IF NOT EXISTS "status_notice_media" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'image',
    "state" TEXT NOT NULL DEFAULT 'processing',
    "bytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "originalName" TEXT NOT NULL DEFAULT '',
    "uploadedByRef" TEXT,
    "uploadedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "noticeId" TEXT,
    "entryId" TEXT,
    "position" INTEGER,
    "attachedAt" TIMESTAMP(3),
    "attachedByRef" TEXT,
    "detachedAt" TIMESTAMP(3),
    "detachedByRef" TEXT,
    "expiredAt" TIMESTAMP(3),

    CONSTRAINT "status_notice_media_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_notice_media_noticeId_entryId_idx" ON "status_notice_media"("noticeId", "entryId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_notice_media_uploadedByRef_createdAt_idx" ON "status_notice_media"("uploadedByRef", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_notice_media_createdAt_idx" ON "status_notice_media"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "status_notice_media_noticeId_entryId_position_key" ON "status_notice_media"("noticeId", "entryId", "position");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'status_notice_media_noticeId_entryId_fkey') THEN
        ALTER TABLE "status_notice_media" ADD CONSTRAINT "status_notice_media_noticeId_entryId_fkey" FOREIGN KEY ("noticeId", "entryId") REFERENCES "status_notice_entries"("noticeId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
