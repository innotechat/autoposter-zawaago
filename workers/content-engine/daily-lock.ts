import type { D1DatabaseLike, R2BucketLike } from "./content-memory";

export interface DailyPublishCheck {
  published: boolean;
  facebookPostId?: string;
  publishedAt?: string;
  planId?: string;
  source?: "r2-lock" | "r2-history" | "d1";
}

function dailyPublishedLockKey(brand: string, format: string, dateStr: string): string {
  const safeBrand = brand.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const safeFormat = format.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `_locks/daily-published/${safeBrand}/${safeFormat}/${dateStr.slice(0, 10)}.json`;
}

function dailyInflightLockKey(brand: string, format: string, dateStr: string): string {
  const safeBrand = brand.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const safeFormat = format.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `_locks/daily-inflight/${safeBrand}/${safeFormat}/${dateStr.slice(0, 10)}.json`;
}

export async function markDailySlotPublished(
  env: { ASSETS?: R2BucketLike },
  brand: string,
  format: string,
  dateStr: string,
  data: { planId: string; facebookPostId?: string; publishedAt: string }
): Promise<void> {
  if (!env.ASSETS || !dateStr) return;
  const key = dailyPublishedLockKey(brand, format, dateStr);
  try {
    await env.ASSETS.put(
      key,
      JSON.stringify({
        brand,
        format,
        date: dateStr.slice(0, 10),
        planId: data.planId,
        facebookPostId: data.facebookPostId || "",
        publishedAt: data.publishedAt
      }),
      { httpMetadata: { contentType: "application/json", cacheControl: "no-store" } }
    );
  } catch (err) {
    console.warn("markDailySlotPublished warning:", err);
  }

  try {
    const inflightKey = dailyInflightLockKey(brand, format, dateStr);
    const assetsAny = env.ASSETS as R2BucketLike & { delete?: (k: string) => Promise<void> };
    if (typeof assetsAny.delete === "function") {
      await assetsAny.delete(inflightKey);
    }
  } catch {
    // Ignore cleanup errors
  }
}

export async function isDailySlotAlreadyPublished(
  env: { ASSETS?: R2BucketLike; DB?: D1DatabaseLike },
  brand: string,
  format: string,
  dateStr: string
): Promise<DailyPublishCheck> {
  const cleanDate = dateStr.slice(0, 10);
  const safeBrand = brand.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const safeFormat = format.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");

  if (env.ASSETS) {
    const lockKey = dailyPublishedLockKey(brand, format, cleanDate);
    try {
      const existingLock = await env.ASSETS.get(lockKey);
      if (existingLock) {
        const data = await existingLock.json().catch(() => ({}));
        return {
          published: true,
          facebookPostId: data?.facebookPostId || undefined,
          publishedAt: data?.publishedAt || undefined,
          planId: data?.planId || undefined,
          source: "r2-lock"
        };
      }
    } catch {
      // Ignore read errors and continue checking history/D1
    }

    // Backfill protection against already-published Content Engine plans in history/
    try {
      const historyPrefix = `history/${safeBrand}/plan-${safeFormat}-${safeBrand}-${cleanDate}-`;
      const listed = await env.ASSETS.list({ prefix: historyPrefix, limit: 10 });
      for (const obj of listed?.objects || []) {
        const stored = await env.ASSETS.get(obj.key);
        if (!stored) continue;
        const rec = await stored.json().catch(() => null);
        if (rec && rec.status === "published") {
          const pubAt = String(rec.createdAt || new Date().toISOString());
          await markDailySlotPublished(env, brand, format, cleanDate, {
            planId: String(rec.id || ""),
            facebookPostId: rec.facebookPostId ? String(rec.facebookPostId) : undefined,
            publishedAt: pubAt
          });
          return {
            published: true,
            facebookPostId: rec.facebookPostId ? String(rec.facebookPostId) : undefined,
            publishedAt: pubAt,
            planId: String(rec.id || ""),
            source: "r2-history"
          };
        }
      }
    } catch {
      // Ignore history list warning
    }
  }

  if (env.DB) {
    try {
      const exactBrand = safeBrand === "innotech" || safeBrand === "inno-tech" ? "InnoTech" : safeBrand === "zawaago" ? "Zawaago" : brand.trim();
      const [y, m, d] = cleanDate.split("-").map((n) => Number(n));
      const nextDate = new Date(Date.UTC(y, (m || 1) - 1, d || 1) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const row = await env.DB.prepare(
        `SELECT id, facebook_post_id, published_at
         FROM content_plans
         WHERE brand = ?
           AND format = ?
           AND scheduled_for >= ?
           AND scheduled_for < ?
           AND (status = 'PUBLISHED' OR (facebook_post_id IS NOT NULL AND facebook_post_id != ''))
         LIMIT 1`
      )
        .bind(exactBrand, format.toUpperCase(), `${cleanDate}T00:00:00`, `${nextDate}T00:00:00`)
        .first<{ id?: string; facebook_post_id?: string; published_at?: string }>();
      if (row?.id) {
        const pubAt = row.published_at || new Date().toISOString();
        await markDailySlotPublished(env, brand, format, cleanDate, {
          planId: row.id,
          facebookPostId: row.facebook_post_id || undefined,
          publishedAt: pubAt
        });
        return {
          published: true,
          facebookPostId: row.facebook_post_id || undefined,
          publishedAt: pubAt,
          planId: row.id,
          source: "d1"
        };
      }
    } catch {
      // Ignore D1 check error; R2 lock/history remain active
    }
  }

  return { published: false };
}

export async function acquireDailyInflightLock(
  env: { ASSETS?: R2BucketLike },
  brand: string,
  format: string,
  dateStr: string,
  planId: string,
  staleMinutes = 10
): Promise<boolean> {
  if (!env.ASSETS || !dateStr) return true;
  const key = dailyInflightLockKey(brand, format, dateStr);
  const nowIso = new Date().toISOString();
  const payload = JSON.stringify({ brand, format, date: dateStr.slice(0, 10), planId, startedAt: nowIso });

  try {
    const putRes = await env.ASSETS.put(key, payload, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json", cacheControl: "no-store" }
    });
    if (putRes) return true;
  } catch {
    // R2 conditional put rejected because lock already exists; check if stale below
  }

  try {
    const existing = await env.ASSETS.get(key);
    if (!existing) {
      const retryPut = await env.ASSETS.put(key, payload, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "application/json", cacheControl: "no-store" }
      }).catch(() => null);
      return Boolean(retryPut);
    }

    const data = await existing.json().catch(() => null);
    if (data?.planId === planId) {
      return true;
    }
    const startedMs = data?.startedAt ? new Date(data.startedAt).getTime() : 0;
    const isStale = !Number.isFinite(startedMs) || Date.now() - startedMs > staleMinutes * 60_000;
    if (!isStale) {
      return false;
    }

    const takeover = await env.ASSETS.put(key, payload, {
      onlyIf: { etagMatches: existing.etag },
      httpMetadata: { contentType: "application/json", cacheControl: "no-store" }
    }).catch(() => null);
    return Boolean(takeover);
  } catch {
    return false;
  }
}

export async function releaseDailyInflightLock(
  env: { ASSETS?: R2BucketLike },
  brand: string,
  format: string,
  dateStr: string,
  planId: string
): Promise<void> {
  if (!env.ASSETS || !dateStr) return;
  const key = dailyInflightLockKey(brand, format, dateStr);
  try {
    const existing = await env.ASSETS.get(key);
    if (!existing) return;
    const data = await existing.json().catch(() => null);
    if (data?.planId && data.planId !== planId) return;
    const assetsAny = env.ASSETS as R2BucketLike & { delete?: (k: string) => Promise<void> };
    if (typeof assetsAny.delete === "function") {
      await assetsAny.delete(key);
    }
  } catch {
    // Ignore cleanup errors
  }
}
