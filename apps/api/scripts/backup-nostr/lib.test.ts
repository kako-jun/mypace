import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeEvents, paginate, countByTag, hasWantedTag, parseNdjson, toNdjson, type NostrEvent } from './lib.ts'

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
