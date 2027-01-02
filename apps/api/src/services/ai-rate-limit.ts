import type { D1Database } from '@cloudflare/workers-types'

/**
 * Fixed-window rate limiting for Workers AI usage (wordrot).
 *
 * Why D1: publish.ts already rate-limits with a D1 table (recent_posts) and
 * server timestamps, so this follows the same style. An in-isolate counter
 * would reset on every isolate recycle and differ per colo, which makes it
 * useless as a cost ceiling. D1 gives one shared counter per key.
 *
 * The limiter is cost-based: callers declare how many "AI units" a request
 * is about to spend (a cached response costs 0 and is never limited), and
 * the window allows up to `limit` units per `windowSeconds` per key.
 */

export interface AiRateLimitConfig {
  /** Max AI units allowed inside one window */
  limit: number
  /** Window length in seconds */
  windowSeconds: number
}

export interface AiRateLimitState {
  windowStart: number
  count: number
}

/**
 * Pure window logic (unit-testable without D1).
 * Returns the next state if the cost fits in the current window, or null
 * when the request must be rejected. An expired window restarts at `now`.
 */
export function nextAiRateLimitState(
  state: AiRateLimitState | null,
  cost: number,
  config: AiRateLimitConfig,
  now: number
): AiRateLimitState | null {
  if (cost <= 0) return state ?? { windowStart: now, count: 0 }
  if (cost > config.limit) return null

  if (!state || now - state.windowStart >= config.windowSeconds) {
    return { windowStart: now, count: cost }
  }
  if (state.count + cost > config.limit) return null
  return { windowStart: state.windowStart, count: state.count + cost }
}

/**
 * Try to consume `cost` units for (scope, key). Returns true when allowed.
 * Rejected requests do not consume budget. Stale rows (windows older than
 * an hour) are cleaned up opportunistically, like recordRecentPost does.
 */
export async function consumeAiRateLimit(
  db: D1Database,
  scope: string,
  key: string,
  cost: number,
  config: AiRateLimitConfig,
  now: number
): Promise<boolean> {
  if (cost <= 0) return true

  const row = await db
    .prepare(`SELECT window_start, count FROM ai_rate_limits WHERE scope = ? AND key = ?`)
    .bind(scope, key)
    .first<{ window_start: number; count: number }>()

  const next = nextAiRateLimitState(
    row ? { windowStart: row.window_start, count: row.count } : null,
    cost,
    config,
    now
  )
  if (!next) return false

  await db.batch([
    db
      .prepare(
        `INSERT INTO ai_rate_limits (scope, key, window_start, count) VALUES (?, ?, ?, ?)
         ON CONFLICT(scope, key) DO UPDATE SET window_start = excluded.window_start, count = excluded.count`
      )
      .bind(scope, key, next.windowStart, next.count),
    db.prepare(`DELETE FROM ai_rate_limits WHERE window_start < ?`).bind(now - 3600),
  ])
  return true
}

/** Client IP for rate-limit keys. Falls back to a shared bucket when absent (local dev). */
export function getClientIp(headers: { get(name: string): string | null }): string {
  return headers.get('CF-Connecting-IP') || headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || 'unknown'
}
