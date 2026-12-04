/**
 * Next.js instrumentation — runs once on server startup (Node.js runtime).
 * Handles background tasks:
 *
 * 1. Scheduled update trigger: checks every 60s if a midnight update is due.
 * 2. Maintenance mode failsafe: if maintenance has been active for >45 minutes
 *    (e.g. update failed/hung and admin isn't watching), auto-disables it so
 *    the site doesn't stay locked forever.
 * 3. Scheduled SEO engine run.
 * 4. Scheduled package changes (price updates / create / delete / replace) —
 *    see lib/packages/scheduled-changes.ts.
 * 5. Hourly clean-up of status-notice photos that were uploaded but never posted —
 *    see lib/status-notices-media-store.ts.
 */

export async function register() {
  // Only run in the Node.js runtime, not Edge
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Lazy-import to avoid pulling Prisma into Edge bundles
  const { default: prisma } = await import("@/lib/prisma");
  const { dispatchWorkflow } = await import("@/lib/github-actions");

  async function upsert(key: string, value: string) {
    await prisma.systemSettings.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });
  }

  async function getSettings(keys: string[]) {
    const rows = await prisma.systemSettings.findMany({ where: { key: { in: keys } } });
    return Object.fromEntries(rows.map(r => [r.key, r.value]));
  }

  async function tick() {
    try {
      const settings = await getSettings([
        "cms_update_status",
        "cms_update_scheduled",
        "cms_update_run_triggered_at",
        "maintenance_mode",
        "github_pat",
        "github_repo_owner",
        "github_repo_name",
        "github_workflow_id",
        "seo_engine_last_run",
        "seo_engine_interval_hours",
      ]);

      const status = settings["cms_update_status"] ?? "idle";
      const maintenanceOn = settings["maintenance_mode"] === "true";

      // ── Task 1: Trigger a scheduled update when its time has come ──────────
      if (status === "scheduled") {
        const scheduledAt = settings["cms_update_scheduled"];
        if (scheduledAt && new Date(scheduledAt) <= new Date()) {
          const pat = settings["github_pat"];
          const owner = settings["github_repo_owner"];
          const repoName = settings["github_repo_name"];
          const workflowId = settings["github_workflow_id"] ?? "deploy.yml";

          if (pat && owner && repoName) {
            const triggeredAt = new Date().toISOString();
            await Promise.all([
              upsert("cms_update_status", "in_progress"),
              upsert("maintenance_mode", "true"),
              upsert("cms_update_run_triggered_at", triggeredAt),
              upsert("cms_update_error", ""),
              upsert("cms_update_scheduled", ""),
            ]);
            try {
              await dispatchWorkflow(owner, repoName, workflowId, "main", pat);
            } catch (err) {
              await Promise.all([
                upsert("cms_update_status", "failed"),
                upsert("maintenance_mode", "false"),
                upsert("cms_update_error", err instanceof Error ? err.message : "Scheduled dispatch failed"),
              ]);
            }
          } else {
            // GitHub not configured — cancel and warn
            await Promise.all([
              upsert("cms_update_status", "failed"),
              upsert("cms_update_scheduled", ""),
              upsert("cms_update_error", "Scheduled update could not run — GitHub settings not configured"),
            ]);
          }
        }
      }

      // ── Task 2: Maintenance mode failsafe ───────────────────────────────────
      // If maintenance has been on for >45 minutes, something went wrong.
      // Auto-disable so the site doesn't stay locked forever.
      if (maintenanceOn && status === "in_progress") {
        const triggeredAt = settings["cms_update_run_triggered_at"];
        if (triggeredAt) {
          const elapsedMs = Date.now() - new Date(triggeredAt).getTime();
          const FAILSAFE_MS = 45 * 60 * 1000; // 45 minutes
          if (elapsedMs > FAILSAFE_MS) {
            await Promise.all([
              upsert("maintenance_mode", "false"),
              upsert("cms_update_status", "failed"),
              upsert("cms_update_error", "Update timed out after 45 minutes — maintenance mode auto-disabled. Check GitHub Actions for details."),
            ]);
          }
        }
      }

      // ── Task 3: Scheduled SEO engine run ────────────────────────────────────
      // Vercel crons don't fire on self-hosted Docker, so the scheduler lives in
      // this tick. If the last run is older than the configured interval, stamp
      // the timestamp FIRST (prevents a double-run if the engine is slow) then
      // execute. Wrapped so an engine failure never crashes the tick.
      {
        const intervalHours = parseInt(settings["seo_engine_interval_hours"] ?? "24", 10) || 24;
        const lastRunRaw = settings["seo_engine_last_run"];
        const lastRunMs = lastRunRaw ? new Date(lastRunRaw).getTime() : 0;
        const dueMs = intervalHours * 60 * 60 * 1000;
        if (!Number.isFinite(lastRunMs) || Date.now() - lastRunMs >= dueMs) {
          await upsert("seo_engine_last_run", new Date().toISOString());
          try {
            const { executeSeoEngineRun } = await import("@/lib/seo-run");
            await executeSeoEngineRun();
          } catch (err) {
            console.error("[SEO] Scheduled engine run failed:", err);
          }
        }
      }

      // ── Task 4: Scheduled package changes ───────────────────────────────────
      // Same self-hosted-Docker-has-no-platform-cron rationale as Task 3 — this is
      // the only place that ever checks for a due price update / create / delete /
      // replace, so if this tick isn't running, scheduled changes silently never
      // apply. Each row applies+fails independently (see that file's own comment).
      try {
        const { applyDueScheduledChanges } = await import("@/lib/packages/scheduled-changes");
        const { applied, failed } = await applyDueScheduledChanges();
        if (applied > 0 || failed > 0) {
          console.log(`[ScheduledChanges] Applied ${applied}, failed ${failed}`);
        }
      } catch (err) {
        console.error("[ScheduledChanges] Tick failed:", err);
      }
    } catch {
      // Silently swallow errors — instrumentation must never crash the server
    }

    // ── Task 5: Status-notice photo clean-up ──────────────────────────────────
    // Outside the block above on purpose: it does not depend on the settings read
    // and must still run when that fails. Runs on the first tick after a start and
    // then once an hour (the function keeps the time itself): expires photos that
    // were uploaded but never posted within 24 hours, removes their files, and
    // clears upload leftovers. See lib/status-notices-media-store.ts.
    try {
      const { sweepNoticeMediaIfDue } = await import("@/lib/status-notices-media-store");
      await sweepNoticeMediaIfDue();
    } catch (err) {
      console.error("[status-notices] Photo clean-up tick failed:", err);
    }
  }

  // Delay first tick by 5s to let Prisma/DB connections establish
  setTimeout(tick, 5_000);
  setInterval(tick, 60_000);

  // Status notices: import the legacy file into the database (idempotent, add-only).
  // Waited for at most 10s so a slow or missing database never holds up the boot;
  // until it has run, the public status page keeps reading the file.
  try {
    const { bootLegacyImport } = await import("@/lib/status-notices-import");
    await bootLegacyImport();
  } catch (e) {
    console.error("[StatusNotices] Legacy import could not be started:", e);
  }

  // Seed plugin registry (idempotent — safe on every startup)
  try {
    const { seedBuiltinPlugins } = await import("@/lib/plugins/registry");
    await seedBuiltinPlugins();
  } catch (e) {
    console.error("[Plugins] Failed to seed plugin registry:", e);
  }

  // Backfill: make existing volt designs available as blocks + live.
  // Volts used to be created isPublic:false, so pre-existing designs render
  // "Volt element unavailable". Flip any still-private rows to public.
  // Idempotent — a no-op once every row is already public.
  try {
    const { count } = await prisma.voltElement.updateMany({
      where: { isPublic: false },
      data: { isPublic: true },
    });
    if (count > 0) {
      console.log(`[Volt] Backfilled ${count} volt element(s) to isPublic:true`);
    }
  } catch (e) {
    console.error("[Volt] Failed to backfill volt isPublic:", e);
  }
}
