import type { D1DatabaseLike } from "./content-memory";
import { getBrandProfile } from "./brand-brain";

let tablesInitialized = false;
let lastD1Error = "";

export function normalizeBrandName(brand: string): string {
  const lower = String(brand || "").trim().toLowerCase();
  if (lower === "innotech" || lower === "inno tech") return "InnoTech";
  if (lower === "zawaago") return "Zawaago";
  return String(brand || "").trim();
}

function addDaysIsoDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.slice(0, 10).split("-").map((n) => Number(n));
  const ms = Date.UTC(y, (m || 1) - 1, d || 1) + days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

export const D1_PERFORMANCE_INDEXES: string[] = [
  "CREATE INDEX IF NOT EXISTS idx_plans_brand_date ON content_plans(brand, scheduled_for)",
  "CREATE INDEX IF NOT EXISTS idx_plans_status ON content_plans(status)",
  "CREATE INDEX IF NOT EXISTS idx_plans_scheduled_for ON content_plans(scheduled_for)",
  "CREATE INDEX IF NOT EXISTS idx_plans_brand_format_sched ON content_plans(brand, format, scheduled_for)",
  "CREATE INDEX IF NOT EXISTS idx_plans_format_status_sched ON content_plans(format, status, scheduled_for)",
  "CREATE INDEX IF NOT EXISTS idx_plans_status_proc ON content_plans(status, processing_started_at)",
  "CREATE INDEX IF NOT EXISTS idx_jobs_state ON content_jobs(state)",
  "CREATE INDEX IF NOT EXISTS idx_jobs_plan_updated ON content_jobs(plan_id, updated_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_jobs_updated ON content_jobs(updated_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_jobs_brand_updated ON content_jobs(brand, updated_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_memory_lookup ON content_memory(brand, topic, angle)",
  "CREATE INDEX IF NOT EXISTS idx_memory_brand_created ON content_memory(brand, created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_memory_created ON content_memory(created_at DESC)",
  "CREATE INDEX IF NOT EXISTS idx_memory_plan_id ON content_memory(plan_id)",
  "CREATE INDEX IF NOT EXISTS idx_cd_plan_id ON creative_directions(plan_id)",
  "CREATE INDEX IF NOT EXISTS idx_qc_plan_id ON content_quality_checks(plan_id)",
  "CREATE INDEX IF NOT EXISTS idx_qc_eval ON content_quality_checks(evaluated_at)"
];

export async function ensurePerformanceIndexes(db?: D1DatabaseLike): Promise<{ created: number; errors: string[] }> {
  if (!db) return { created: 0, errors: [] };
  let created = 0;
  const errors: string[] = [];
  for (const ddl of D1_PERFORMANCE_INDEXES) {
    try {
      await db.prepare(ddl).run();
      created += 1;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { created, errors };
}

export function getLastD1Error(): string {
  return lastD1Error;
}

function clearD1Error() {
  lastD1Error = "";
}

function recordD1Error(context: string, err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  lastD1Error = `${context}: ${msg}`;
  return msg;
}

export async function ensureContentEngineTables(db?: D1DatabaseLike): Promise<boolean> {
  if (!db || tablesInitialized) return true;

  try {
    // Fast probe on cold isolates so we skip 28 DDL statements once schema already exists
    const probeOk = await db
      .prepare("SELECT p.processing_started_at, s.id FROM content_settings s LEFT JOIN content_plans p ON 1=0 LIMIT 1")
      .first()
      .then(() => true)
      .catch(() => false);
    if (probeOk) {
      tablesInitialized = true;
      clearD1Error();
      return true;
    }

    // Execute atomic DDL statements to avoid multi-statement parse errors in Cloudflare D1
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS content_brands (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          handle TEXT NOT NULL,
          mission TEXT NOT NULL,
          config_json TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS content_plans (
          id TEXT PRIMARY KEY,
          brand TEXT NOT NULL,
          format TEXT NOT NULL,
          pillar TEXT NOT NULL,
          sub_pillar TEXT NOT NULL,
          objective TEXT NOT NULL,
          topic TEXT NOT NULL,
          angle TEXT NOT NULL,
          hook TEXT NOT NULL,
          caption_brief TEXT,
          cta TEXT NOT NULL,
          target_audience TEXT NOT NULL,
          language TEXT NOT NULL,
          scheduled_for TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PLANNED',
          quality_score REAL,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS creative_directions (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL,
          brand TEXT NOT NULL,
          format TEXT NOT NULL,
          visual_family TEXT NOT NULL,
          subject TEXT NOT NULL,
          composition TEXT NOT NULL,
          camera_perspective TEXT,
          lighting TEXT,
          color_palette TEXT,
          environment TEXT,
          character_styling TEXT,
          visual_metaphor TEXT,
          aspect_ratio TEXT NOT NULL,
          branding_treatment TEXT NOT NULL,
          no_text_policy INTEGER NOT NULL DEFAULT 1,
          prompt_output TEXT NOT NULL,
          scenes_json TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS content_memory (
          id TEXT PRIMARY KEY,
          brand TEXT NOT NULL,
          plan_id TEXT,
          format TEXT NOT NULL,
          pillar TEXT NOT NULL,
          topic TEXT NOT NULL,
          angle TEXT NOT NULL,
          hook TEXT NOT NULL,
          visual_family TEXT NOT NULL,
          visual_concept TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          published_at TEXT,
          status TEXT NOT NULL DEFAULT 'planned',
          performance_score REAL,
          created_at TEXT DEFAULT (datetime('now'))
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS content_jobs (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL,
          brand TEXT NOT NULL,
          format TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'PLANNED',
          retry_count INTEGER NOT NULL DEFAULT 0,
          max_retries INTEGER NOT NULL DEFAULT 3,
          current_step TEXT,
          asset_url TEXT,
          video_url TEXT,
          caption TEXT,
          error_message TEXT,
          execution_logs TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS content_quality_checks (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL,
          overall_score REAL NOT NULL,
          passed INTEGER NOT NULL,
          content_score REAL NOT NULL,
          visual_score REAL NOT NULL,
          repetition_score REAL NOT NULL,
          details_json TEXT NOT NULL,
          retry_directive TEXT,
          evaluated_at TEXT DEFAULT (datetime('now'))
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS content_performance (
          id TEXT PRIMARY KEY,
          plan_id TEXT,
          brand TEXT NOT NULL,
          format TEXT NOT NULL,
          topic TEXT NOT NULL,
          angle TEXT NOT NULL,
          visual_family TEXT NOT NULL,
          reach INTEGER DEFAULT 0,
          recorded_at TEXT DEFAULT (datetime('now'))
        )`
      )
      .run();

    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS content_settings (
          id TEXT PRIMARY KEY,
          settings_json TEXT NOT NULL,
          updated_at TEXT DEFAULT (datetime('now'))
        )`
      )
      .run();

    // Create base + composite performance indexes (non-blocking per index)
    await ensurePerformanceIndexes(db);

    // Seed default brands
    for (const name of ["Zawaago", "InnoTech"]) {
      const p = getBrandProfile(name);
      await db
        .prepare(
          `INSERT OR IGNORE INTO content_brands (id, name, handle, mission, config_json) VALUES (?, ?, ?, ?, ?)`
        )
        .bind(p.id, p.name, p.handle, p.mission, JSON.stringify(p))
        .run();
    }

    // Safe incremental column additions for 10-day autonomous execution
    const optionalColumns = [
      "ALTER TABLE content_plans ADD COLUMN plan_json TEXT",
      "ALTER TABLE content_plans ADD COLUMN generated_caption TEXT",
      "ALTER TABLE content_plans ADD COLUMN generated_media_url TEXT",
      "ALTER TABLE content_plans ADD COLUMN facebook_post_id TEXT",
      "ALTER TABLE content_plans ADD COLUMN day_index INTEGER",
      "ALTER TABLE content_plans ADD COLUMN plan_batch_id TEXT",
      "ALTER TABLE content_plans ADD COLUMN published_at TEXT",
      "ALTER TABLE content_plans ADD COLUMN retry_count INTEGER DEFAULT 0",
      "ALTER TABLE content_plans ADD COLUMN next_retry_at TEXT",
      "ALTER TABLE content_plans ADD COLUMN error_message TEXT",
      "ALTER TABLE content_plans ADD COLUMN processing_started_at TEXT",
      "ALTER TABLE content_jobs ADD COLUMN facebook_post_id TEXT",
      "ALTER TABLE content_jobs ADD COLUMN published_at TEXT",
      "ALTER TABLE content_jobs ADD COLUMN next_retry_at TEXT",
    ];
    for (const ddl of optionalColumns) {
      try {
        await db.prepare(ddl).run();
      } catch {
        // Ignored if column already exists
      }
    }

    // Ensure index on processing_started_at after optional column exists
    await db
      .prepare("CREATE INDEX IF NOT EXISTS idx_plans_status_proc ON content_plans(status, processing_started_at)")
      .run()
      .catch(() => {});

    tablesInitialized = true;
    clearD1Error();
    return true;
  } catch (err) {
    recordD1Error("ensureContentEngineTables", err);
    console.error("ensureContentEngineTables error:", err);
    return false;
  }
}

export async function savePlanToD1(plan: any, db?: D1DatabaseLike): Promise<void> {
  if (!db) return;
  try {
    const postPlan = plan.format === "POST" ? plan : undefined;
    const reelPlan = plan.format === "REEL" ? plan : undefined;
    const generatedCaption = postPlan?.generatedCaption || "";
    const generatedMedia = postPlan?.generatedImageUrl || reelPlan?.generatedVideoUrl || "";
    const fbPostId = postPlan?.facebookPostId || reelPlan?.facebookPostId || reelPlan?.facebookVideoId || "";
    const publishedAt = plan.publishedAt || null;

    await db
      .prepare(
        `INSERT INTO content_plans (
          id, brand, format, pillar, sub_pillar, objective, topic, angle, hook,
          caption_brief, cta, target_audience, language, scheduled_for, status,
          quality_score, plan_json, generated_caption, generated_media_url,
          facebook_post_id, day_index, plan_batch_id, published_at,
          retry_count, next_retry_at, error_message, processing_started_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          quality_score = excluded.quality_score,
          plan_json = excluded.plan_json,
          generated_caption = excluded.generated_caption,
          generated_media_url = excluded.generated_media_url,
          facebook_post_id = excluded.facebook_post_id,
          published_at = excluded.published_at,
          retry_count = excluded.retry_count,
          next_retry_at = excluded.next_retry_at,
          error_message = excluded.error_message,
          processing_started_at = excluded.processing_started_at,
          updated_at = datetime('now')`
      )
      .bind(
        plan.id,
        plan.brand,
        plan.format,
        plan.pillar,
        plan.subPillar || "general",
        plan.objective || "education",
        plan.topic,
        plan.angle,
        plan.hook,
        plan.captionBrief || null,
        plan.cta,
        plan.targetAudience || "Business Owners",
        plan.language || "English",
        plan.scheduledFor,
        plan.status,
        plan.qualityScore || null,
        JSON.stringify(plan),
        generatedCaption || null,
        generatedMedia || null,
        fbPostId || null,
        plan.dayIndex || null,
        plan.planBatchId || null,
        publishedAt,
        Number(plan.retryCount || 0),
        plan.nextRetryAt || null,
        plan.errorMessage || null,
        plan.processingStartedAt || null
      )
      .run();

    if (postPlan?.creativeDirection) {
      const cd = postPlan.creativeDirection;
      await db
        .prepare(
          `INSERT OR REPLACE INTO creative_directions (
            id, plan_id, brand, format, visual_family, subject, composition,
            camera_perspective, lighting, color_palette, environment,
            character_styling, visual_metaphor, aspect_ratio, branding_treatment,
            no_text_policy, prompt_output
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          `cd-${plan.id}`,
          plan.id,
          plan.brand,
          plan.format,
          cd.visualFamily,
          cd.subject,
          cd.composition,
          cd.cameraPerspective || "",
          cd.lighting || "",
          cd.colorPalette || "",
          cd.environment || "",
          cd.characterStyling || "",
          cd.visualMetaphor || "",
          cd.aspectRatio || "1:1",
          cd.brandingTreatment || "Subtle watermark",
          cd.noTextPolicy ? 1 : 0,
          cd.promptOutput || ""
        )
        .run();
    }
    clearD1Error();
  } catch (err) {
    recordD1Error("savePlanToD1", err);
    console.warn("savePlanToD1 warning:", err);
  }
}

export async function loadPlansFromD1(
  db?: D1DatabaseLike,
  brand?: string,
  status?: string,
  limit = 120,
  minDateStr?: string
): Promise<any[]> {
  if (!db) return [];
  try {
    const safeLimit = Math.min(200, Math.max(1, Number(limit || 120)));
    const defaultMinDate = minDateStr || new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    let query =
      "SELECT plan_json, status, quality_score, generated_caption, generated_media_url, facebook_post_id, published_at, retry_count, next_retry_at, error_message, processing_started_at FROM content_plans WHERE scheduled_for >= ?";
    const binds: any[] = [`${defaultMinDate}T00:00:00`];
    if (brand && brand !== "All") {
      query += " AND brand = ?";
      binds.push(normalizeBrandName(brand));
    }
    if (status && status !== "All") {
      query += " AND status = ?";
      binds.push(status);
    }
    query += " ORDER BY scheduled_for ASC LIMIT ?";
    binds.push(safeLimit);

    const res = await db.prepare(query).bind(...binds).all();
    const plans: any[] = [];
    for (const row of res.results || []) {
      if (row.plan_json) {
        try {
          const parsed = JSON.parse(row.plan_json as string);
          if (row.status) parsed.status = row.status;
          if (row.quality_score) parsed.qualityScore = row.quality_score;
          if (row.generated_caption) parsed.generatedCaption = row.generated_caption;
          if (row.generated_media_url) {
            if (parsed.format === "POST") parsed.generatedImageUrl = row.generated_media_url;
            else if (parsed.format === "REEL") parsed.generatedVideoUrl = row.generated_media_url;
          }
          if (row.facebook_post_id) {
            parsed.facebookPostId = row.facebook_post_id;
            if (parsed.format === "REEL") parsed.facebookVideoId = row.facebook_post_id;
          }
          if (row.published_at) parsed.publishedAt = row.published_at;
          if (row.retry_count !== undefined && row.retry_count !== null) parsed.retryCount = Number(row.retry_count);
          if (row.next_retry_at) parsed.nextRetryAt = row.next_retry_at;
          if (row.error_message) parsed.errorMessage = row.error_message;
          if (row.processing_started_at) parsed.processingStartedAt = row.processing_started_at;
          plans.push(parsed);
        } catch (_) {}
      }
    }
    clearD1Error();
    return plans;
  } catch (err) {
    recordD1Error("loadPlansFromD1", err);
    console.warn("loadPlansFromD1 warning:", err);
    return [];
  }
}

export async function loadPendingPostPlansFromD1(
  db?: D1DatabaseLike,
  limit = 10,
  minDateStr?: string,
  maxDateStr?: string
): Promise<any[]> {
  if (!db) return [];
  try {
    const safeLimit = Math.min(25, Math.max(1, Number(limit || 10)));
    const istToday = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
    const minBound = `${minDateStr || addDaysIsoDate(istToday, -1)}T00:00:00`;
    const maxBound = `${maxDateStr || addDaysIsoDate(istToday, 2)}T00:00:00`;

    const res = await db
      .prepare(
        `SELECT plan_json, status, quality_score, generated_caption, generated_media_url, facebook_post_id, published_at, retry_count, next_retry_at, error_message, processing_started_at
         FROM content_plans
         WHERE format = 'POST'
           AND status IN ('PLANNED', 'APPROVED', 'RETRYING', 'READY')
           AND scheduled_for >= ?
           AND scheduled_for < ?
           AND (facebook_post_id IS NULL OR facebook_post_id = '')
         ORDER BY scheduled_for ASC
         LIMIT ?`
      )
      .bind(minBound, maxBound, safeLimit)
      .all();
    const plans: any[] = [];
    for (const row of res.results || []) {
      if (row.plan_json) {
        try {
          const parsed = JSON.parse(row.plan_json as string);
          if (row.status) parsed.status = row.status;
          if (row.quality_score) parsed.qualityScore = row.quality_score;
          if (row.generated_caption) parsed.generatedCaption = row.generated_caption;
          if (row.generated_media_url) parsed.generatedImageUrl = row.generated_media_url;
          if (row.facebook_post_id) parsed.facebookPostId = row.facebook_post_id;
          if (row.published_at) parsed.publishedAt = row.published_at;
          if (row.retry_count !== undefined && row.retry_count !== null) parsed.retryCount = Number(row.retry_count);
          if (row.next_retry_at) parsed.nextRetryAt = row.next_retry_at;
          if (row.error_message) parsed.errorMessage = row.error_message;
          if (row.processing_started_at) parsed.processingStartedAt = row.processing_started_at;
          plans.push(parsed);
        } catch (_) {}
      }
    }
    clearD1Error();
    return plans;
  } catch (err) {
    const msg = recordD1Error("loadPendingPostPlansFromD1", err);
    console.error("loadPendingPostPlansFromD1 error:", msg);
    throw new Error(`D1 pending post query failed: ${msg}`);
  }
}

export async function getPlanFromD1(id: string, db?: D1DatabaseLike): Promise<any | null> {
  if (!db) return null;
  try {
    const row = await db
      .prepare(
        "SELECT plan_json, status, quality_score, generated_caption, generated_media_url, facebook_post_id, published_at, retry_count, next_retry_at, error_message, processing_started_at FROM content_plans WHERE id = ?"
      )
      .bind(id)
      .first<any>();
    if (!row || !row.plan_json) return null;
    const parsed = JSON.parse(row.plan_json as string);
    if (row.status) parsed.status = row.status;
    if (row.quality_score) parsed.qualityScore = row.quality_score;
    if (row.generated_caption) parsed.generatedCaption = row.generated_caption;
    if (row.generated_media_url) {
      if (parsed.format === "POST") parsed.generatedImageUrl = row.generated_media_url;
      else if (parsed.format === "REEL") parsed.generatedVideoUrl = row.generated_media_url;
    }
    if (row.facebook_post_id) {
      parsed.facebookPostId = row.facebook_post_id;
      if (parsed.format === "REEL") parsed.facebookVideoId = row.facebook_post_id;
    }
    if (row.published_at) parsed.publishedAt = row.published_at;
    if (row.retry_count !== undefined && row.retry_count !== null) parsed.retryCount = Number(row.retry_count);
    if (row.next_retry_at) parsed.nextRetryAt = row.next_retry_at;
    if (row.error_message) parsed.errorMessage = row.error_message;
    if (row.processing_started_at) parsed.processingStartedAt = row.processing_started_at;
    return parsed;
  } catch (err) {
    console.warn("getPlanFromD1 warning:", err);
    return null;
  }
}

export async function updatePlanInD1(id: string, updates: Record<string, any>, db?: D1DatabaseLike): Promise<void> {
  if (!db) return;
  try {
    const existing = await getPlanFromD1(id, db);
    const merged = { ...(existing || {}), ...updates, id, updatedAt: new Date().toISOString() };
    await savePlanToD1(merged, db);
  } catch (err) {
    console.warn("updatePlanInD1 warning:", err);
  }
}

export async function hasPlanForBrandFormatDateD1(
  brand: string,
  format: string,
  dateStr: string,
  db?: D1DatabaseLike
): Promise<boolean> {
  if (!db) return false;
  try {
    const normalizedBrand = normalizeBrandName(brand);
    const cleanDate = dateStr.slice(0, 10);
    const nextDate = addDaysIsoDate(cleanDate, 1);
    const row = await db
      .prepare(
        `SELECT id FROM content_plans
         WHERE brand = ?
           AND format = ?
           AND scheduled_for >= ?
           AND scheduled_for < ?
           AND status != 'CANCELLED'
         LIMIT 1`
      )
      .bind(normalizedBrand, format, `${cleanDate}T00:00:00`, `${nextDate}T00:00:00`)
      .first<{ id: string }>();
    clearD1Error();
    return Boolean(row?.id);
  } catch (err) {
    const msg = recordD1Error("hasPlanForBrandFormatDateD1", err);
    console.error("hasPlanForBrandFormatDateD1 error:", msg);
    throw new Error(`D1 slot existence check failed: ${msg}`);
  }
}

export async function loadExistingPlanSlotKeysFromD1(
  minDateStr: string,
  db?: D1DatabaseLike,
  daysAhead = 15
): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!db) return keys;
  try {
    const cleanMin = minDateStr.slice(0, 10);
    const maxDate = addDaysIsoDate(cleanMin, Math.max(1, daysAhead) + 2);
    const res = await db
      .prepare(
        `SELECT brand, format, substr(scheduled_for, 1, 10) AS date_str
         FROM content_plans
         WHERE scheduled_for >= ?
           AND scheduled_for < ?
           AND status != 'CANCELLED'
         LIMIT 400`
      )
      .bind(`${cleanMin}T00:00:00`, `${maxDate}T00:00:00`)
      .all<{ brand: string; format: string; date_str: string }>();
    for (const row of res.results || []) {
      if (row.brand && row.format && row.date_str) {
        keys.add(`${row.brand.toLowerCase()}|${row.format}|${row.date_str}`);
      }
    }
    clearD1Error();
  } catch (err) {
    const msg = recordD1Error("loadExistingPlanSlotKeysFromD1", err);
    console.error("loadExistingPlanSlotKeysFromD1 error:", msg);
    throw new Error(`D1 slot keys query failed: ${msg}`);
  }
  return keys;
}

export async function claimPlanForStageD1(
  planId: string,
  expectedStatuses: string[],
  targetStatus: string,
  db?: D1DatabaseLike
): Promise<boolean> {
  if (!db) return true;
  if (expectedStatuses.length === 0) return false;
  const placeholders = expectedStatuses.map(() => "?").join(", ");
  const nowIso = new Date().toISOString();
  try {
    const res = await db
      .prepare(
        `UPDATE content_plans
         SET status = ?, processing_started_at = ?, updated_at = datetime('now')
         WHERE id = ?
           AND status IN (${placeholders})
           AND (facebook_post_id IS NULL OR facebook_post_id = '')`
      )
      .bind(targetStatus, nowIso, planId, ...expectedStatuses)
      .run();
    const changes = Number(res?.meta?.changes ?? 0);
    return changes > 0;
  } catch (err) {
    recordD1Error("claimPlanForStageD1", err);
    console.warn("claimPlanForStageD1 warning:", err);
    return false;
  }
}

export async function recoverStaleGeneratingPlansD1(db?: D1DatabaseLike, staleMinutes = 10): Promise<number> {
  if (!db) return 0;
  const cutoffIso = new Date(Date.now() - staleMinutes * 60 * 1000).toISOString();
  try {
    const res = await db
      .prepare(
        `UPDATE content_plans
         SET status = 'RETRYING',
             processing_started_at = NULL,
             error_message = 'Recovered stale lock after timeout.',
             updated_at = datetime('now')
         WHERE status IN ('GENERATING', 'PUBLISHING')
           AND (facebook_post_id IS NULL OR facebook_post_id = '')
           AND (processing_started_at IS NULL OR processing_started_at < ?)`
      )
      .bind(cutoffIso)
      .run();
    return Number(res?.meta?.changes ?? 0);
  } catch (err) {
    recordD1Error("recoverStaleGeneratingPlansD1", err);
    console.warn("recoverStaleGeneratingPlansD1 warning:", err);
    return 0;
  }
}

export async function saveQualityCheckToD1(check: any, db?: D1DatabaseLike): Promise<void> {
  if (!db) return;
  try {
    await db
      .prepare(
        `INSERT INTO content_quality_checks (
          id, plan_id, overall_score, passed, content_score, visual_score,
          repetition_score, details_json, retry_directive, evaluated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        `qc-${crypto.randomUUID()}`,
        check.planId,
        check.overallScore,
        check.passed ? 1 : 0,
        check.contentScore,
        check.visualScore,
        check.repetitionScore,
        JSON.stringify(check.dimensions || []),
        check.retryDirective ? JSON.stringify(check.retryDirective) : null,
        check.evaluatedAt || new Date().toISOString()
      )
      .run();
  } catch (err) {
    console.warn("saveQualityCheckToD1 warning:", err);
  }
}

export async function loadJobsFromD1(db?: D1DatabaseLike, brand?: string, limit = 60): Promise<any[]> {
  if (!db) return [];
  try {
    const safeLimit = Math.min(150, Math.max(1, Number(limit || 60)));
    let query = "SELECT * FROM content_jobs";
    const binds: any[] = [];
    if (brand && brand !== "All") {
      query += " WHERE brand = ?";
      binds.push(normalizeBrandName(brand));
    }
    query += " ORDER BY updated_at DESC LIMIT ?";
    binds.push(safeLimit);
    const res = await db.prepare(query).bind(...binds).all();
    const jobs: any[] = [];
    for (const row of res.results || []) {
      let logs = [];
      try { logs = JSON.parse((row.execution_logs as string) || "[]"); } catch {}
      jobs.push({
        id: row.id as string,
        planId: row.plan_id as string,
        brand: row.brand as string,
        format: row.format as any,
        state: row.state as any,
        retryCount: Number(row.retry_count || 0),
        maxRetries: Number(row.max_retries || 3),
        currentStep: (row.current_step as string) || "",
        assetUrl: (row.asset_url as string) || undefined,
        videoUrl: (row.video_url as string) || undefined,
        caption: (row.caption as string) || undefined,
        facebookPostId: (row.facebook_post_id as string) || undefined,
        publishedAt: (row.published_at as string) || undefined,
        errorMessage: (row.error_message as string) || undefined,
        logs,
        createdAt: row.created_at as string,
        updatedAt: row.updated_at as string
      });
    }
    clearD1Error();
    return jobs;
  } catch (err) {
    recordD1Error("loadJobsFromD1", err);
    console.warn("loadJobsFromD1 warning:", err);
    return [];
  }
}

/**
 * Bounded retention pruning to keep autoposter-db well under Cloudflare D1's
 * 500 MB free-tier storage cap and prevent table scans from growing over time.
 */
export async function pruneOldD1Records(
  db?: D1DatabaseLike,
  retainDays = 14,
  batchSize = 500
): Promise<{
  deletedPlans: number;
  deletedCreativeDirections: number;
  deletedJobs: number;
  deletedMemory: number;
  deletedQualityChecks: number;
}> {
  if (!db) {
    return {
      deletedPlans: 0,
      deletedCreativeDirections: 0,
      deletedJobs: 0,
      deletedMemory: 0,
      deletedQualityChecks: 0
    };
  }
  const safeDays = Math.min(90, Math.max(3, Number(retainDays || 14)));
  const safeBatch = Math.min(2000, Math.max(50, Number(batchSize || 500)));
  const cutoffDate = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const cutoffIso = `${cutoffDate}T00:00:00`;

  const runDelete = async (sql: string, binds: any[]): Promise<number> => {
    try {
      const res = await db.prepare(sql).bind(...binds).run();
      return Number(res?.meta?.changes ?? 0);
    } catch (err) {
      console.warn("pruneOldD1Records warning:", err);
      return 0;
    }
  };

  const deletedPlans = await runDelete(
    `DELETE FROM content_plans
     WHERE id IN (
       SELECT id FROM content_plans
       WHERE scheduled_for < ?
       LIMIT ?
     )`,
    [cutoffIso, safeBatch]
  );

  const deletedCreativeDirections = await runDelete(
    `DELETE FROM creative_directions
     WHERE id IN (
       SELECT id FROM creative_directions
       WHERE created_at < ?
       LIMIT ?
     )`,
    [cutoffDate, safeBatch]
  );

  const deletedJobs = await runDelete(
    `DELETE FROM content_jobs
     WHERE id IN (
       SELECT id FROM content_jobs
       WHERE updated_at < ?
       LIMIT ?
     )`,
    [cutoffDate, safeBatch]
  );

  const deletedMemory = await runDelete(
    `DELETE FROM content_memory
     WHERE id IN (
       SELECT id FROM content_memory
       WHERE created_at < ?
       LIMIT ?
     )`,
    [cutoffDate, safeBatch]
  );

  const deletedQualityChecks = await runDelete(
    `DELETE FROM content_quality_checks
     WHERE id IN (
       SELECT id FROM content_quality_checks
       WHERE evaluated_at < ?
       LIMIT ?
     )`,
    [cutoffDate, safeBatch]
  );

  return {
    deletedPlans,
    deletedCreativeDirections,
    deletedJobs,
    deletedMemory,
    deletedQualityChecks
  };
}
