/**
 * Re-runnable backup of MyPace / Hanoba posts from public Nostr relays.
 *
 * Usage:
 *   pnpm backup:nostr [-- --out <dir>]      (from the repo root)
 *   pnpm -C apps/api backup:nostr -- --out <dir>
 *
 * Output (outside the repo, default ~/nostr-backup/): events.ndjson, summary.json.
 * See docs/development/nostr-backup.md.
 */
import { verifyEvent } from 'nostr-tools/pure'
import { homedir } from 'node:os'
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, realpathSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DELETE_KIND,
  POST_KINDS,
  addressOf,
  chunk,
  keepDeletions,
  TAGS,
  buildSummary,
  hasWantedTag,
  mergeEvents,
  paginate,
  parseNdjson,
  relayReport,
  toNdjson,
  type NostrEvent,
  type RelayReport,
} from './lib.ts'
import { RelayConn } from './relay.ts'

const PLAIN_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://nostr.mom',
  'wss://nostr.oxtr.dev',
  'wss://yabu.me',
  'wss://relay.nostr.wirednet.jp',
  'wss://relay-jp.nostr.wirednet.jp',
  'wss://relay.primal.net',
  'wss://nostr.wine',
  'wss://offchain.pub',
]
/** Rejects #t-only filters; only NIP-50 `search` works. */
const SEARCH_RELAYS = ['wss://search.nos.today']
const LIMIT = 500
const TIMEOUT_MS = 15000
const PROFILE_BATCH = 100
const DELETION_BATCH = 100

function parseOut(): string {
  const i = process.argv.indexOf('--out')
  const raw = i >= 0 ? process.argv[i + 1] : undefined
  if (i >= 0 && !raw) throw new Error('--out requires a directory')
  const p = raw ?? join(homedir(), 'nostr-backup')
  return resolve(p.startsWith('~') ? join(homedir(), p.slice(1)) : p)
}

function assertOutsideRepo(out: string) {
  const repoRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../..'))
  // Resolve symlinks via the nearest existing ancestor so a link into the repo cannot bypass the check.
  let probe = out
  const rest: string[] = []
  while (!existsSync(probe) && dirname(probe) !== probe) {
    rest.unshift(probe.slice(dirname(probe).length + 1))
    probe = dirname(probe)
  }
  const real = join(realpathSync(probe), ...rest)
  if (real === repoRoot || real.startsWith(repoRoot + sep)) {
    throw new Error(`refusing to write inside the repo (${out}); pick a directory outside it`)
  }
}

interface RelayState {
  url: string
  search: boolean
  conn: RelayConn | null
  events: NostrEvent[]
  status: RelayReport['status']
  reason?: string
}

async function fetchPosts(st: RelayState) {
  const conn = new RelayConn(st.url, TIMEOUT_MS)
  try {
    await conn.open()
  } catch (e) {
    st.status = 'skipped'
    st.reason = (e as Error).message
    return
  }
  st.conn = conn
  const queries: Array<Record<string, unknown>> = st.search
    ? TAGS.map((t) => ({ search: t, kinds: [...POST_KINDS] }))
    : [{ kinds: [...POST_KINDS], '#t': [...TAGS] }]
  for (const base of queries) {
    const r = await paginate(async (until) => {
      const res = await conn.req({ ...base, limit: LIMIT, ...(until !== undefined ? { until } : {}) })
      return { events: res.events, error: res.error }
    })
    st.events.push(...r.events)
    if (r.error) {
      // CLOSED/error with nothing at all = the relay refuses the query; with some events = partial.
      st.status = st.events.length ? 'partial' : 'skipped'
      st.reason = r.error
      return
    }
  }
}

async function fetchProfiles(st: RelayState, authors: string[]) {
  if (!st.conn || st.search || st.status === 'skipped') return
  for (let i = 0; i < authors.length; i += PROFILE_BATCH) {
    const res = await st.conn.req({
      kinds: [0],
      authors: authors.slice(i, i + PROFILE_BATCH),
      limit: PROFILE_BATCH * 2,
    })
    st.events.push(...res.events.filter((e) => e.kind === 0))
    if (res.error) {
      if (st.status === 'ok') {
        st.status = 'partial'
        st.reason = `profiles: ${res.error}`
      }
      return
    }
  }
}

/** Ask one relay for kind 5 that reference stored posts: `#e` by id, `#a` by address of addressable events. */
async function fetchDeletions(st: RelayState, ids: string[], addrs: string[]) {
  if (!st.conn || st.search || st.status === 'skipped') return
  const conn = st.conn
  const queries: Array<Record<string, unknown>> = [
    ...chunk(ids, DELETION_BATCH).map((b) => ({ '#e': b })),
    ...chunk(addrs, DELETION_BATCH).map((b) => ({ '#a': b })),
  ]
  for (const q of queries) {
    // A batch can match more than LIMIT kind 5 events; walk back with `until` until nothing new comes.
    const r = await paginate(async (until) => {
      const res = await conn.req({
        kinds: [DELETE_KIND],
        ...q,
        limit: LIMIT,
        ...(until !== undefined ? { until } : {}),
      })
      return { events: res.events.filter((e) => e.kind === DELETE_KIND), error: res.error }
    })
    st.events.push(...r.events)
    if (r.error) {
      if (st.status === 'ok') {
        st.status = 'partial'
        st.reason = `deletions: ${r.error}`
      }
      return
    }
  }
}

async function main() {
  const out = parseOut()
  assertOutsideRepo(out)
  mkdirSync(out, { recursive: true })
  const eventsPath = join(out, 'events.ndjson')
  const existing = existsSync(eventsPath) ? parseNdjson(readFileSync(eventsPath, 'utf8')) : []
  console.log(`output: ${out}  (existing events: ${existing.length})`)

  const states: RelayState[] = [
    ...PLAIN_RELAYS.map((url) => ({ url, search: false })),
    ...SEARCH_RELAYS.map((url) => ({ url, search: true })),
  ].map((r) => ({ ...r, conn: null, events: [], status: 'ok' as const }))

  await Promise.all(
    states.map(async (st) => {
      try {
        await fetchPosts(st)
      } catch (e) {
        st.status = 'error'
        st.reason = (e as Error).message
      }
      console.log(`[posts] ${st.url}: ${st.status} ${st.events.length}${st.reason ? ` (${st.reason})` : ''}`)
    })
  )

  let invalid = 0
  const verified = new Map<string, boolean>()
  const isValid = (ev: NostrEvent) => {
    let ok = verified.get(ev.id)
    if (ok === undefined) {
      try {
        ok = verifyEvent(ev as never)
      } catch {
        ok = false
      }
      verified.set(ev.id, ok)
      if (!ok) invalid++
    }
    return ok
  }
  const accept = (ev: NostrEvent) =>
    (POST_KINDS as readonly number[]).includes(ev.kind) && hasWantedTag(ev) && isValid(ev)
  for (const st of states) st.events = st.events.filter(accept)

  const posts = mergeEvents(
    existing,
    states.flatMap((s) => s.events)
  ).events
  const stored = posts.filter((e) => e.kind !== 0 && e.kind !== DELETE_KIND)
  const authors = [...new Set(stored.map((e) => e.pubkey))]
  const idOwner = new Map(stored.map((e) => [e.id, e.pubkey]))
  const addrs = new Set(stored.map(addressOf).filter((a): a is string => a !== null))
  console.log(`authors: ${authors.length}; fetching kind 0 profiles and kind 5 deletions`)

  // Profiles are reported separately from post counts but share the relay's report.
  const postCounts = new Map(states.map((s) => [s.url, s.events.length]))
  await Promise.all(
    states.map(async (st) => {
      try {
        const before = st.events.length
        await fetchProfiles(st, authors)
        const wanted = new Set(authors)
        st.events = st.events.filter((e) => e.kind !== 0 || (wanted.has(e.pubkey) && isValid(e)))
        console.log(`[profiles] ${st.url}: +${st.events.length - before}`)
      } catch (e) {
        console.log(`[profiles] ${st.url}: error ${(e as Error).message}`)
      }
      // Independent of the profile step: a profile failure must not skip deletions.
      try {
        const before = st.events.length
        await fetchDeletions(st, [...idOwner.keys()], [...addrs])
        st.events = keepDeletions(st.events, idOwner, addrs, isValid)
        console.log(`[deletions] ${st.url}: +${st.events.length - before}`)
      } catch (e) {
        console.log(`[deletions] ${st.url}: error ${(e as Error).message}`)
      } finally {
        st.conn?.close()
      }
    })
  )

  const { events, added } = mergeEvents(
    existing,
    states.flatMap((s) => s.events)
  )
  const relays = states.map((st) => {
    const r = relayReport(
      st.url,
      st.events.filter((e) => e.kind !== 0 && e.kind !== DELETE_KIND),
      st.status,
      st.reason
    )
    r.count = postCounts.get(st.url) ?? r.count
    return {
      ...r,
      profiles: st.events.filter((e) => e.kind === 0).length,
      deletions: st.events.filter((e) => e.kind === DELETE_KIND).length,
    }
  })

  const summary = buildSummary({ relays, events, invalid, added })
  const tmp = `${eventsPath}.tmp`
  writeFileSync(tmp, toNdjson(events))
  renameSync(tmp, eventsPath)
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  console.log(JSON.stringify({ ...summary, relays: undefined }, null, 2))
  console.log(`wrote ${events.length} events -> ${eventsPath}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
