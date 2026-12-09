import { describe, it, expect, vi, beforeEach } from 'vitest'

const querySync = vi.fn().mockResolvedValue([])
const publish = vi.fn().mockReturnValue([Promise.resolve('ok')])

vi.mock('nostr-tools/pool', () => ({
  SimplePool: class {
    querySync = querySync
    publish = publish
  },
}))

import { GENERAL_RELAYS, SEARCH_RELAYS, RELAYS, QUERY_MAX_WAIT_MS } from './constants'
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
})
