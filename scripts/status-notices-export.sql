-- Status notices: write the database's notices back out in the LEGACY FILE shape
-- (data/status-notices.json), for rolling back to an image that still reads the file.
--
-- Pure SQL, read-only, one statement: it needs only the database, not the app.
--   docker exec -i <postgres-container> psql -U <user> -d <database> -At \
--     < scripts/status-notices-export.sql > status-notices.json.new
-- Check the result (for example `jq length status-notices.json.new`), put it in
-- place of data/status-notices.json in the app's data volume, and only THEN start
-- the old image.
--
-- What it writes (the same as legacyExport in lib/status-notices-rows.ts, for the
-- same notices the app reads in lib/status-notices-server.ts):
--   - every OPEN notice that is not deleted, plus the newest 200 RESOLVED ones
--     that are not deleted (by ord), all newest first (ord DESC);
--   - each notice's entries in order (seq), without superseded closing messages
--     and without revisions;
--   - "closing": true only on a closing entry; times as ISO UTC with milliseconds.
-- Authors, deleted notices and replaced messages stay in the database only.
--
-- The timestamp columns hold UTC (Prisma writes UTC into TIMESTAMP(3)).
-- The old image shows at most 200 notices and refuses to save a file over 1 MB;
-- older resolved notices stay in the database only.

WITH shown AS (
  SELECT o.* FROM "status_notices" o
  WHERE o."deletedAt" IS NULL AND o."status" <> 'resolved'
  UNION ALL
  (
    SELECT r.* FROM "status_notices" r
    WHERE r."deletedAt" IS NULL AND r."status" = 'resolved'
    ORDER BY r."ord" DESC
    LIMIT 200
  )
)
SELECT COALESCE(json_agg(t.notice ORDER BY t.ord DESC), '[]'::json) AS notices
FROM (
  SELECT
    n."ord" AS ord,
    json_build_object(
      'id', n."id",
      'category', n."category",
      'kind', n."kind",
      'services', to_json(n."services"),
      'area', n."area",
      'places', n."places",
      'status', n."status",
      'createdAt', to_char(n."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'resolvedAt', to_char(n."resolvedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'scheduledStart', to_char(n."scheduledStart", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'scheduledEnd', to_char(n."scheduledEnd", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'entries', (
        SELECT COALESCE(json_agg(
          CASE WHEN e."closing"
            THEN json_build_object('id', e."id", 'text', e."text", 'at', to_char(e."at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'closing', true)
            ELSE json_build_object('id', e."id", 'text', e."text", 'at', to_char(e."at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          END
          ORDER BY e."seq"
        ), '[]'::json)
        FROM "status_notice_entries" e
        WHERE e."noticeId" = n."id" AND e."supersededAt" IS NULL
      )
    ) AS notice
  FROM shown n
) t;
