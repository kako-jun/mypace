import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextAiRateLimitState, consumeAiRateLimit, getClientIp } from '../src/services/ai-rate-limit'

const CONFIG = { limit: 60, windowSeconds: 60 }

// ---- nextAiRateLimitState (pure window logic) ----

test('first consume opens a window with the cost', () => {
  assert.deepEqual(nextAiRateLimitState(null, 1, CONFIG, 1000), { windowStart: 1000, count: 1 })
})

test('consumes accumulate inside the window', () => {
  assert.deepEqual(nextAiRateLimitState({ windowStart: 1000, count: 50 }, 10, CONFIG, 1030), {
    windowStart: 1000,
    count: 60,
  })
})

test('consume that would exceed the limit is rejected', () => {
  assert.equal(nextAiRateLimitState({ windowStart: 1000, count: 55 }, 6, CONFIG, 1030), null)
})

test('a single cost larger than the limit is always rejected', () => {
  assert.equal(nextAiRateLimitState(null, 61, CONFIG, 1000), null)
})

test('an expired window restarts at now', () => {
  assert.deepEqual(nextAiRateLimitState({ windowStart: 1000, count: 60 }, 5, CONFIG, 1060), {
    windowStart: 1060,
    count: 5,
  })
})

test('one second before expiry the old window still applies', () => {
  assert.equal(nextAiRateLimitState({ windowStart: 1000, count: 60 }, 1, CONFIG, 1059), null)
})

test('zero cost never rejects and does not consume', () => {
  assert.deepEqual(nextAiRateLimitState({ windowStart: 1000, count: 60 }, 0, CONFIG, 1030), {
    windowStart: 1000,
    count: 60,
  })
})

// ---- consumeAiRateLimit (D1-backed, in-memory fake) ----

function createFakeDb() {
  const rows = new Map<string, { window_start: number; count: number }>()
  const makeStatement = (sql: string) => {
    let args: unknown[] = []
    const stmt = {
      bind(...a: unknown[]) {
        args = a
        return stmt
      },
      async first() {
        if (sql.includes('SELECT window_start')) {
          const row = rows.get(`${args[0]}|${args[1]}`)
          return row ? { ...row } : null
        }
        return null
      },
      async run() {
        if (sql.includes('INSERT INTO ai_rate_limits')) {
          rows.set(`${args[0]}|${args[1]}`, { window_start: args[2] as number, count: args[3] as number })
        } else if (sql.includes('DELETE FROM ai_rate_limits')) {
          for (const [k, v] of rows) {
            if (v.window_start < (args[0] as number)) rows.delete(k)
          }
        }
        return { success: true }
      },
    }
    return stmt
  }
  return {
    rows,
    prepare(sql: string) {
      return makeStatement(sql)
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      for (const s of statements) await s.run()
      return []
    },
  }
}

test('consumeAiRateLimit allows up to the limit, then rejects without consuming', async () => {
  const db = createFakeDb()
  const now = 10_000
  assert.equal(await consumeAiRateLimit(db as never, 'wordrot-ai', '1.2.3.4', 50, CONFIG, now), true)
  assert.equal(await consumeAiRateLimit(db as never, 'wordrot-ai', '1.2.3.4', 10, CONFIG, now + 10), true)
  assert.equal(await consumeAiRateLimit(db as never, 'wordrot-ai', '1.2.3.4', 1, CONFIG, now + 20), false)
  // Rejection must not consume: exactly at the limit still holds after the window rolls over
  assert.equal(await consumeAiRateLimit(db as never, 'wordrot-ai', '1.2.3.4', 60, CONFIG, now + 60), true)
})

test('consumeAiRateLimit separates scopes and keys', async () => {
  const db = createFakeDb()
  const now = 20_000
  assert.equal(await consumeAiRateLimit(db as never, 'wordrot-ai', '1.2.3.4', 60, CONFIG, now), true)
  assert.equal(await consumeAiRateLimit(db as never, 'wordrot-ai', '5.6.7.8', 60, CONFIG, now), true)
  assert.equal(
    await consumeAiRateLimit(db as never, 'wordrot-retry-all', '1.2.3.4', 1, { limit: 1, windowSeconds: 600 }, now),
    true
  )
  assert.equal(
    await consumeAiRateLimit(db as never, 'wordrot-retry-all', '1.2.3.4', 1, { limit: 1, windowSeconds: 600 }, now + 60),
    false
  )
})

test('consumeAiRateLimit with zero cost always allows and writes nothing', async () => {
  const db = createFakeDb()
  assert.equal(await consumeAiRateLimit(db as never, 'wordrot-ai', '1.2.3.4', 0, CONFIG, 30_000), true)
  assert.equal(db.rows.size, 0)
})

// ---- getClientIp ----

test('getClientIp prefers CF-Connecting-IP, falls back to X-Forwarded-For, then unknown', () => {
  const headers = (obj: Record<string, string>) => ({
    get: (name: string) => obj[name] ?? null,
  })
  assert.equal(getClientIp(headers({ 'CF-Connecting-IP': '1.1.1.1', 'X-Forwarded-For': '2.2.2.2' })), '1.1.1.1')
  assert.equal(getClientIp(headers({ 'X-Forwarded-For': '2.2.2.2, 3.3.3.3' })), '2.2.2.2')
  assert.equal(getClientIp(headers({})), 'unknown')
})
