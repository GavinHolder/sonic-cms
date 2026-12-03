-- Network status notices move from data/status-notices.json to the database.
-- New tables only. Generated with `prisma migrate diff` (schema to schema); the
-- only edits are IF NOT EXISTS and the guarded foreign key, so it is safe to run
-- again and the later `prisma db push` finds nothing to change.

-- CreateTable
CREATE TABLE IF NOT EXISTS "status_notices" (
    "id" TEXT NOT NULL,
    "ord" BIGSERIAL NOT NULL,
    "category" TEXT NOT NULL,
    "kind" TEXT,
    "services" TEXT[],
    "area" TEXT NOT NULL DEFAULT '',
    "places" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "scheduledStart" TIMESTAMP(3),
    "scheduledEnd" TIMESTAMP(3),
    "authorRef" TEXT,
    "authorName" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" TEXT,

    CONSTRAINT "status_notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "status_notice_entries" (
    "noticeId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "closing" BOOLEAN NOT NULL DEFAULT false,
    "supersededAt" TIMESTAMP(3),
    "revisions" JSONB NOT NULL DEFAULT '[]',
    "authorRef" TEXT,
    "authorName" TEXT,

    CONSTRAINT "status_notice_entries_pkey" PRIMARY KEY ("noticeId","id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "status_notice_import_conflicts" (
    "id" TEXT NOT NULL,
    "noticeId" TEXT NOT NULL,
    "fileSha" TEXT NOT NULL,
    "fileJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "status_notice_import_conflicts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "status_feed_incidents" (
    "id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "serviceKey" TEXT NOT NULL,
    "startedAt" TEXT NOT NULL,
    "endedAt" TEXT NOT NULL,
    "endedUtc" TIMESTAMP(3) NOT NULL,
    "seconds" INTEGER NOT NULL,
    "dayKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "status_feed_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "status_notices_ord_key" ON "status_notices"("ord");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_notices_status_deletedAt_idx" ON "status_notices"("status", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "status_notice_entries_noticeId_seq_key" ON "status_notice_entries"("noticeId", "seq");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "status_feed_incidents_endedUtc_idx" ON "status_feed_incidents"("endedUtc");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "status_feed_incidents_serviceKey_startedAt_key" ON "status_feed_incidents"("serviceKey", "startedAt");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'status_notice_entries_noticeId_fkey') THEN
    ALTER TABLE "status_notice_entries" ADD CONSTRAINT "status_notice_entries_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "status_notices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
