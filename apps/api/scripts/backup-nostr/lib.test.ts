import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mergeEvents,
  paginate,
  countByTag,
  hasWantedTag,
  parseNdjson,
  toNdjson,
  addressOf,
  chunk,
  deletesStored,
  buildSummary,
  keepDeletions,
  type NostrEvent,
} from './lib.ts'

let n = 0
const ev = (over: Partial<NostrEvent> = {}): NostrEvent => ({
  id: over.id ?? `id${++n}`,
  pubkey: 'pk1',
  created_at: 1000,
  kind: 1,
  tags: [['t', 'mypace']],
  content: '',
  sig: 's',
  ...over,
})

test('mergeEvents dedupes by id, sorts ascending, reports added', () => {
  const a = ev({ id: 'a', created_at: 30 })
  const b = ev({ id: 'b', created_at: 10 })
  const first = mergeEvents([], [a, b, { ...a }])
  assert.deepEqual(
    first.events.map((e) => e.id),
    ['b', 'a']
  )
  assert.equal(first.added, 2)
  const second = mergeEvents(first.events, [ev({ id: 'c', created_at: 20 }), a])
  assert.deepEqual(
    second.events.map((e) => e.id),
    ['b', 'c', 'a']
  )
  assert.equal(second.added, 1)
})

test('mergeEvents keeps all kind 1/6 but only newest replaceable', () => {
  const p1 = ev({ id: 'p1', kind: 0, created_at: 1, tags: [] })
  const p2 = ev({ id: 'p2', kind: 0, created_at: 2, tags: [] })
  const m1 = ev({ id: 'm1', kind: 30001, created_at: 1, tags: [['d', 'x']] })
  const m2 = ev({ id: 'm2', kind: 30001, created_at: 2, tags: [['d', 'x']] })
  const m3 = ev({ id: 'm3', kind: 30001, created_at: 1, tags: [['d', 'y']] })
  const r = ev({ id: 'r1', kind: 6, created_at: 1 })
  const r2 = ev({ id: 'r2', kind: 6, created_at: 2 })
  const ids = mergeEvents([p1, m1], [p2, m2, m3, r, r2])
    .events.map((e) => e.id)
    .sort()
  assert.deepEqual(ids, ['m2', 'm3', 'p2', 'r1', 'r2'])
})

// Fake relay holding events, capping each page at `cap` like a real relay's limit.
function fakeRelay(all: NostrEvent[], cap: number) {
  let calls = 0
  return {
    calls: () => calls,
    fetchPage: async (until?: number) => {
      calls++
      const page = all
        .filter((e) => until === undefined || e.created_at <= until)
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, cap)
      return { events: page }
    },
  }
}

test('paginate walks back through all events, including same-timestamp ties at page boundary', async () => {
  const all = [
    ...Array.from({ length: 7 }, (_, i) => ev({ id: `e${i}`, created_at: 100 + i })),
    ev({ id: 'tie1', created_at: 103 }),
    ev({ id: 'tie2', created_at: 103 }),
  ]
  const relay = fakeRelay(all, 3)
  const r = await paginate(relay.fetchPage)
  assert.equal(new Set(r.events.map((e) => e.id)).size, all.length)
  assert.equal(r.error, undefined)
})

test('paginate stops when the relay returns nothing new, and on error keeps partial', async () => {
  const relay = fakeRelay([ev({ created_at: 5 })], 500)
  const r = await paginate(relay.fetchPage)
  assert.equal(r.events.length, 1)
  assert.equal(relay.calls(), 3)

  let k = 0
  const r2 = await paginate(async () =>
    ++k === 1 ? { events: [ev({ created_at: 9 })] } : { events: [], error: 'boom' }
  )
  assert.equal(r2.events.length, 1)
  assert.equal(r2.error, 'boom')
})

test('tag helpers and ndjson roundtrip', () => {
  const a = ev({
    tags: [
      ['t', 'MyPace'],
      ['t', 'hanoba'],
    ],
  })
  const b = ev({ tags: [['t', 'other']] })
  assert.equal(hasWantedTag(a), true)
  assert.equal(hasWantedTag(b), false)
  assert.deepEqual(countByTag([a, b]), { mypace: 1, hanoba: 1, plantstr: 0 })
  assert.deepEqual(
    parseNdjson(toNdjson([a, b]) + 'garbage\n').map((e) => e.id),
    [a.id, b.id]
  )
})

test('addressOf: only addressable kinds, d defaults to empty', () => {
  assert.equal(addressOf(ev({ kind: 30023, tags: [['d', 'x']] })), '30023:pk1:x')
  assert.equal(addressOf(ev({ kind: 30001, tags: [] })), '30001:pk1:')
  assert.equal(addressOf(ev({ kind: 1 })), null)
})

test('chunk splits into batches', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
  assert.deepEqual(chunk([], 2), [])
})

test('deletesStored: e needs same-owner stored id, a needs stored address of the signer', () => {
  const owners = new Map([['p1', 'pk1']])
  const addrs = new Set(['30023:pk1:x'])
  const del = (tags: string[][], pubkey = 'pk1') => ev({ kind: 5, pubkey, tags })
  assert.equal(deletesStored(del([['e', 'p1']]), owners, addrs), true)
  assert.equal(deletesStored(del([['e', 'p1']], 'evil'), owners, addrs), false)
  assert.equal(deletesStored(del([['e', 'other']]), owners, addrs), false)
  assert.equal(deletesStored(del([['a', '30023:pk1:x']]), owners, addrs), true)
  assert.equal(deletesStored(del([['a', '30023:pk1:y']]), owners, addrs), false)
  assert.equal(deletesStored(del([['a', '30023:pk1:x']], 'evil'), owners, addrs), false)
  assert.equal(deletesStored(ev({ kind: 1, tags: [['e', 'p1']] }), owners, addrs), false)
})

test('kind 5 merges idempotently and is not counted as a post', () => {
  const d = ev({ id: 'd1', kind: 5, tags: [['e', 'p1']], created_at: 50 })
  const first = mergeEvents([ev({ id: 'p1' })], [d])
  const second = mergeEvents(first.events, [{ ...d }])
  assert.equal(second.added, 0)
  assert.equal(second.events.length, 2)
  const s = buildSummary({ relays: [], events: second.events, invalid: 0, added: 0 })
  assert.equal(s.totals.posts, 1)
  assert.equal(s.totals.byKind['5'], 1)
})

test('keepDeletions keeps non-kind-5, drops unrelated or badly signed kind 5', () => {
  const owners = new Map([['p1', 'pk1']])
  const post = ev({ id: 'x' })
  const good = ev({ id: 'g', kind: 5, tags: [['e', 'p1']] })
  const unrelated = ev({ id: 'u', kind: 5, tags: [['e', 'zzz']] })
  const foreign = ev({ id: 'f', kind: 5, pubkey: 'evil', tags: [['e', 'p1']] })
  const badSig = ev({ id: 'b', kind: 5, tags: [['e', 'p1']] })
  const out = keepDeletions([post, good, unrelated, foreign, badSig], owners, new Set(), (e) => e.id !== 'b')
  assert.deepEqual(
    out.map((e) => e.id),
    ['x', 'g']
  )
})

test('paginate walks past a full page of kind 5 (more matches than the relay limit)', async () => {
  const all = Array.from({ length: 5 }, (_, i) => ev({ id: `k${i}`, kind: 5, created_at: 100 - i }))
  const limit = 2
  const r = await paginate(async (until) => ({
    events: all.filter((e) => until === undefined || e.created_at <= until).slice(0, limit),
  }))
  assert.equal(r.events.length, 5)
})
