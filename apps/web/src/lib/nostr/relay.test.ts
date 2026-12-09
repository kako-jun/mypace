import { describe, it, expect, vi, beforeEach } from 'vitest'

const querySync = vi.fn().mockResolvedValue([])
const publish = vi.fn().mockReturnValue([Promise.resolve('ok')])

vi.mock('nostr-tools/pool', () => ({
  SimplePool: class {
    querySync = querySync
    publish = publish
  },
}))

import { GENERAL_RELAYS, SEARCH_RELAYS, RELAYS, ARCHIVE_RELAY, QUERY_MAX_WAIT_MS } from './constants'
import { fetchEventById, publishEvent } from './relay'

describe('relay constants', () => {
  it('GENERAL_RELAYS includes damus, nos.lol and the relays that hold #t:mypace posts', () => {
    for (const url of [
      'wss://relay.damus.io',
      'wss://nos.lol',
      'wss://nostr.mom',
      'wss://nostr.oxtr.dev',
      'wss://yabu.me',
      'wss://relay.nostr.wirednet.jp',
    ]) {
      expect(GENERAL_RELAYS).toContain(url)
    }
    expect(new Set(GENERAL_RELAYS).size).toBe(GENERAL_RELAYS.length)
  })

  it('archive relay is the first general relay and is also a publish target', () => {
    expect(ARCHIVE_RELAY).toBe('wss://nostr-keep-relay.kako-jun.workers.dev')
    expect(GENERAL_RELAYS[0]).toBe(ARCHIVE_RELAY)
    expect(RELAYS).toContain(ARCHIVE_RELAY)
  })

  it('publish target RELAYS covers every search and general relay', () => {
    for (const url of [...SEARCH_RELAYS, ...GENERAL_RELAYS]) {
      expect(RELAYS).toContain(url)
    }
  })
})

describe('relay queries', () => {
  beforeEach(() => {
    querySync.mockClear()
    publish.mockClear()
  })

  it('passes maxWait to querySync so a dead relay cannot stall fetches', async () => {
    await fetchEventById('a'.repeat(64))
    expect(querySync).toHaveBeenCalled()
    for (const call of querySync.mock.calls) {
      expect(call[2]).toEqual({ maxWait: QUERY_MAX_WAIT_MS })
    }
  })

  it('publishes to all configured relays', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
    await publishEvent({
      id: 'x',
      pubkey: 'y',
      created_at: 1,
      kind: 7,
      tags: [],
      content: '+',
      sig: 'z',
    } as never)
    expect(publish.mock.calls[0][0]).toEqual(RELAYS)
  })

  it('succeeds when the archive relay rejects but another relay accepts', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
    publish.mockReturnValueOnce(
      RELAYS.map((url) =>
        url === ARCHIVE_RELAY ? Promise.reject(new Error('blocked: not an archived tag')) : Promise.resolve('ok')
      )
    )
    await expect(
      publishEvent({ id: 'x', pubkey: 'y', created_at: 1, kind: 7, tags: [], content: '+', sig: 'z' } as never)
    ).resolves.toBeUndefined()
  })

  it('still fails when every relay rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
    publish.mockReturnValueOnce(RELAYS.map(() => Promise.reject(new Error('blocked'))))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(
      publishEvent({ id: 'x', pubkey: 'y', created_at: 1, kind: 7, tags: [], content: '+', sig: 'z' } as never)
    ).rejects.toBeDefined()
    spy.mockRestore()
  })
})
