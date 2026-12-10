/**
 * Pure helpers for the Nostr backup script (no network, no filesystem).
 */

export interface NostrEvent {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
  sig: string
}

export const TAGS = ['mypace', 'hanoba', 'plantstr'] as const
export const POST_KINDS = [1, 6, 30023, 30001] as const
export const DELETE_KIND = 5
const REPLACEABLE_KINDS = new Set([0, 30001, 30023])

/** Key that identifies "the same logical event" for replaceable kinds; the id for everything else. */
export function replaceKey(ev: NostrEvent): string {
  if (!REPLACEABLE_KINDS.has(ev.kind)) return `id:${ev.id}`
  if (ev.kind === 0) return `0:${ev.pubkey}`
  const d = ev.tags.find((t) => t[0] === 'd')?.[1] ?? ''
  return `${ev.kind}:${ev.pubkey}:${d}`
}

/** Dedupe by id, keep only the newest of each replaceable (kind 0/30001/30023) key, sort by created_at asc. */
export function mergeEvents(existing: NostrEvent[], incoming: NostrEvent[]): { events: NostrEvent[]; added: number } {
  const byId = new Map<string, NostrEvent>()
  for (const ev of existing) byId.set(ev.id, ev)
  for (const ev of incoming) if (!byId.has(ev.id)) byId.set(ev.id, ev)

  const newest = new Map<string, NostrEvent>()
  for (const ev of byId.values()) {
    const k = replaceKey(ev)
    const cur = newest.get(k)
    if (!cur || ev.created_at > cur.created_at || (ev.created_at === cur.created_at && ev.id < cur.id))
      newest.set(k, ev)
  }
  const events = [...newest.values()].sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1))
  const existingIds = new Set(existing.map((e) => e.id))
  const added = events.filter((e) => !existingIds.has(e.id)).length
  return { events, added }
}

/** Address ("kind:pubkey:d") of an addressable event (30000-39999); null for any other kind. */
export function addressOf(ev: NostrEvent): string | null {
  if (ev.kind < 30000 || ev.kind >= 40000) return null
  return `${ev.kind}:${ev.pubkey}:${ev.tags.find((t) => t[0] === 'd')?.[1] ?? ''}`
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/**
 * True when a kind 5 deletes something we hold (NIP-09): an `e` tag naming a stored event id
 * signed by the same pubkey, or an `a` tag naming a stored address of the same pubkey.
 * `idOwner` maps stored event id -> pubkey; `addrs` is the set of stored addresses.
 */
export function deletesStored(
  ev: NostrEvent,
  idOwner: ReadonlyMap<string, string>,
  addrs: ReadonlySet<string>
): boolean {
  if (ev.kind !== DELETE_KIND) return false
  return ev.tags.some((t) => {
    if (t[0] === 'e') return idOwner.get(t[1] ?? '') === ev.pubkey
    if (t[0] === 'a') return (t[1] ?? '').split(':')[1] === ev.pubkey && addrs.has(t[1] ?? '')
    return false
  })
}

/** Drop kind 5 events that do not delete something we hold, or whose signature is invalid; keep everything else. */
export function keepDeletions(
  events: NostrEvent[],
  idOwner: ReadonlyMap<string, string>,
  addrs: ReadonlySet<string>,
  isValid: (ev: NostrEvent) => boolean
): NostrEvent[] {
  return events.filter((e) => e.kind !== DELETE_KIND || (deletesStored(e, idOwner, addrs) && isValid(e)))
}

/** True when the event carries one of the wanted #t tags. */
export function hasWantedTag(ev: NostrEvent, tags: readonly string[] = TAGS): boolean {
  return ev.tags.some((t) => t[0] === 't' && tags.includes((t[1] ?? '').toLowerCase()))
}

export interface PageResult {
  events: NostrEvent[]
  /** false when the relay failed mid-way; pagination stops and the reason is reported. */
  error?: string
}

/**
 * Walk backwards with `until` until a page brings no new events.
 * `until` is inclusive (oldest created_at of the previous page), so events sharing a
 * timestamp at a page boundary are not lost; progress is guaranteed because we stop
 * as soon as a page contains nothing new (after one step past a possibly saturated timestamp).
 */
export async function paginate(
  fetchPage: (until: number | undefined) => Promise<PageResult>,
  maxPages = 200
): Promise<{ events: NostrEvent[]; pages: number; error?: string }> {
  const seen = new Map<string, NostrEvent>()
  let until: number | undefined
  let pages = 0
  let error: string | undefined
  let steppedPast = false
  while (pages < maxPages) {
    const page = await fetchPage(until)
    pages++
    let fresh = 0
    for (const ev of page.events) {
      if (!seen.has(ev.id)) {
        seen.set(ev.id, ev)
        fresh++
      }
    }
    if (page.error) {
      error = page.error
      break
    }
    if (page.events.length === 0) break
    const oldest = Math.min(...page.events.map((e) => e.created_at))
    if (fresh === 0) {
      // Stuck on one timestamp (more same-second events than the relay's limit)? Step past it once.
      if (steppedPast) break
      steppedPast = true
      until = oldest - 1
      continue
    }
    steppedPast = false
    until = oldest
  }
  return { events: [...seen.values()], pages, error }
}

export interface RelayReport {
  url: string
  status: 'ok' | 'partial' | 'skipped' | 'error'
  reason?: string
  count: number
  oldest: string | null
  newest: string | null
}

const iso = (ts: number) => new Date(ts * 1000).toISOString()

export function relayReport(
  url: string,
  events: NostrEvent[],
  status: RelayReport['status'],
  reason?: string
): RelayReport {
  const ts = events.map((e) => e.created_at)
  return {
    url,
    status,
    ...(reason ? { reason } : {}),
    count: events.length,
    oldest: ts.length ? iso(Math.min(...ts)) : null,
    newest: ts.length ? iso(Math.max(...ts)) : null,
  }
}

export function countByTag(events: NostrEvent[], tags: readonly string[] = TAGS): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(tags.map((t) => [t, 0]))
  for (const ev of events) {
    const mine = new Set(ev.tags.filter((t) => t[0] === 't').map((t) => (t[1] ?? '').toLowerCase()))
    for (const t of tags) if (mine.has(t)) out[t]++
  }
  return out
}

export function buildSummary(args: {
  relays: RelayReport[]
  events: NostrEvent[]
  invalid: number
  added: number
  now?: Date
}) {
  const posts = args.events.filter((e) => e.kind !== 0 && e.kind !== DELETE_KIND)
  const profiles = args.events.filter((e) => e.kind === 0)
  const ts = posts.map((e) => e.created_at)
  const authors = new Set(posts.map((e) => e.pubkey))
  const byKind: Record<string, number> = {}
  for (const e of args.events) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1
  return {
    generatedAt: (args.now ?? new Date()).toISOString(),
    relays: args.relays,
    totals: {
      events: args.events.length,
      posts: posts.length,
      addedThisRun: args.added,
      invalidSignatures: args.invalid,
      oldestPost: ts.length ? iso(Math.min(...ts)) : null,
      newestPost: ts.length ? iso(Math.max(...ts)) : null,
      authors: authors.size,
      authorsWithProfile: profiles.filter((p) => authors.has(p.pubkey)).length,
      byKind,
    },
    tags: countByTag(posts),
  }
}

export function parseNdjson(text: string): NostrEvent[] {
  const out: NostrEvent[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const ev = JSON.parse(line)
      if (ev && typeof ev.id === 'string' && typeof ev.created_at === 'number') out.push(ev)
    } catch {
      /* skip corrupt line */
    }
  }
  return out
}

export const toNdjson = (events: NostrEvent[]) =>
  events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '')
