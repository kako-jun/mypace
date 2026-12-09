import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALL_RELAYS, GENERAL_RELAYS, PUBLIC_RELAYS, ARCHIVE_RELAY } from '../src/constants'

test('archive relay is first in ALL_RELAYS and GENERAL_RELAYS', () => {
  assert.equal(ARCHIVE_RELAY, 'wss://nostr-keep-relay.kako-jun.workers.dev')
  assert.equal(ALL_RELAYS[0], ARCHIVE_RELAY)
  assert.equal(GENERAL_RELAYS[0], ARCHIVE_RELAY)
})

test('PUBLIC_RELAYS never contains the archive relay (it rejects untagged events)', () => {
  assert.ok(!PUBLIC_RELAYS.includes(ARCHIVE_RELAY))
  assert.equal(PUBLIC_RELAYS[0], 'wss://nostr.mom')
})

test('a small RELAY_COUNT still includes a public relay that holds data', () => {
  assert.ok(ALL_RELAYS.slice(0, 2).includes('wss://nostr.mom'))
})
