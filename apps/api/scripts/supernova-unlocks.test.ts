import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSupernovaUnlocks, type SupernovaDefinition, type SupernovaUserStats } from '../src/services/supernova'
import type { StellaColorCounts } from '../src/services/stella'

function def(id: string): SupernovaDefinition {
  return {
    id,
    name: id,
    description: '',
    category: 'single',
    threshold: 1,
    supernova_color: 'green',
    reward_green: 0,
    reward_red: 0,
    reward_blue: 0,
    reward_purple: 0,
  }
}

function counts(partial: Partial<StellaColorCounts> = {}): StellaColorCounts {
  return { yellow: 0, green: 0, red: 0, blue: 0, purple: 0, ...partial }
}

function stats(partial: Partial<SupernovaUserStats> = {}): SupernovaUserStats {
  return {
    serialNumber: null,
    totalStella: 0,
    totalGivenStella: 0,
    postCount: 0,
    supernovaCount: 0,
    received: counts(),
    given: counts(),
    unlockedIds: new Set<string>(),
    ...partial,
  }
}

function ids(result: SupernovaDefinition[]): string[] {
  return result.map((d) => d.id)
}

test('no unlocks when the user has done nothing yet', () => {
  const definitions = [
    def('first_post'),
    def('first_received_stella'),
    def('first_given_stella'),
    def('penguin_100'),
    def('posts_10'),
    def('received_green_10'),
    def('given_blue_10'),
    def('supernova_10'),
  ]
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats()), [])
})

test('first_post unlocks via the triggering event even with postCount 0', () => {
  const result = checkSupernovaUnlocks([def('first_post')], stats({ event: 'first_post' }))
  assert.deepEqual(ids(result), ['first_post'])
})

test('first_post unlocks from postCount alone, without an event', () => {
  const result = checkSupernovaUnlocks([def('first_post')], stats({ postCount: 1 }))
  assert.deepEqual(ids(result), ['first_post'])
})

test('first stella achievements unlock via event or totals', () => {
  assert.deepEqual(
    ids(checkSupernovaUnlocks([def('first_received_stella')], stats({ event: 'first_received_stella' }))),
    ['first_received_stella']
  )
  assert.deepEqual(ids(checkSupernovaUnlocks([def('first_received_stella')], stats({ totalStella: 3 }))), [
    'first_received_stella',
  ])
  assert.deepEqual(ids(checkSupernovaUnlocks([def('first_given_stella')], stats({ event: 'first_given_stella' }))), [
    'first_given_stella',
  ])
  assert.deepEqual(ids(checkSupernovaUnlocks([def('first_given_stella')], stats({ totalGivenStella: 1 }))), [
    'first_given_stella',
  ])
  // An unrelated event does not unlock them
  assert.deepEqual(checkSupernovaUnlocks([def('first_received_stella')], stats({ event: 'first_post' })), [])
})

test('penguin achievements follow the serial number thresholds', () => {
  const definitions = [def('penguin_100'), def('penguin_250'), def('penguin_500'), def('penguin_1000')]
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ serialNumber: 100 }))), [
    'penguin_100',
    'penguin_250',
    'penguin_500',
    'penguin_1000',
  ])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ serialNumber: 300 }))), [
    'penguin_500',
    'penguin_1000',
  ])
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ serialNumber: 1001 })), [])
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ serialNumber: null })), [])
})

test('already unlocked supernovas are skipped', () => {
  const result = checkSupernovaUnlocks(
    [def('first_post'), def('posts_10')],
    stats({ postCount: 10, unlockedIds: new Set(['first_post']) })
  )
  assert.deepEqual(ids(result), ['posts_10'])
})

test('received_<color>_N unlocks at the exact threshold, not below', () => {
  const definitions = [def('received_green_10'), def('received_green_100')]
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ received: counts({ green: 9 }) })), [])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ received: counts({ green: 10 }) }))), [
    'received_green_10',
  ])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ received: counts({ green: 100 }) }))), [
    'received_green_10',
    'received_green_100',
  ])
})

test('received_<color>_N covers the red and blue regex alternatives', () => {
  const definitions = [def('received_red_10'), def('received_blue_10')]
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ received: counts({ red: 10 }) }))), [
    'received_red_10',
  ])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ received: counts({ blue: 10 }) }))), [
    'received_blue_10',
  ])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ received: counts({ red: 10, blue: 10 }) }))), [
    'received_red_10',
    'received_blue_10',
  ])
  // Counts for a different colour do not satisfy the red/blue branches
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ received: counts({ green: 100 }) })), [])
})

test('given_<color>_N covers the red and blue regex alternatives', () => {
  const definitions = [def('given_red_10'), def('given_blue_10')]
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ given: counts({ red: 10 }) }))), ['given_red_10'])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ given: counts({ blue: 10 }) }))), ['given_blue_10'])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ given: counts({ red: 10, blue: 10 }) }))), [
    'given_red_10',
    'given_blue_10',
  ])
  // Counts for a different colour do not satisfy the red/blue branches
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ given: counts({ purple: 100 }) })), [])
})

test('received_yellow_10 never unlocks: yellow is counted but excluded from the regex', () => {
  const definitions = [def('received_yellow_10')]
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ received: counts({ yellow: 10 }) })), [])
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ received: counts({ yellow: 100 }) })), [])
})

test('given_yellow_10 never unlocks: yellow is counted but excluded from the regex', () => {
  const definitions = [def('given_yellow_10')]
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ given: counts({ yellow: 10 }) })), [])
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ given: counts({ yellow: 100 }) })), [])
})

test('given_<color>_N does not unlock one below the threshold', () => {
  const definitions = [def('given_purple_10')]
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ given: counts({ purple: 9 }) })), [])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ given: counts({ purple: 10 }) }))), [
    'given_purple_10',
  ])
})

test('given_<color>_N reads the given counts, not the received ones', () => {
  const definitions = [def('given_purple_10'), def('given_purple_100')]
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ received: counts({ purple: 100 }) })), [])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ given: counts({ purple: 100 }) }))), [
    'given_purple_10',
    'given_purple_100',
  ])
})

test('posts_N compares against postCount', () => {
  const definitions = [def('posts_10'), def('posts_100')]
  // One below the threshold does not unlock
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ postCount: 9 })), [])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ postCount: 10 }))), ['posts_10'])
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ postCount: 100 }))), ['posts_10', 'posts_100'])
})

test('first_supernova unlocks when another supernova unlocks in the same batch', () => {
  const definitions = [def('first_post'), def('first_supernova')]
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ postCount: 1 }))), ['first_post', 'first_supernova'])
})

test('first_supernova listed first does not unlock from a later same-batch unlock', () => {
  // Sequential semantics: the meta definition is evaluated before first_post
  // has been added to the batch, so only first_post unlocks
  const definitions = [def('first_supernova'), def('first_post')]
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ postCount: 1 }))), ['first_post'])
})

test('first_supernova stays locked when nothing else unlocks and none are held', () => {
  assert.deepEqual(checkSupernovaUnlocks([def('first_supernova')], stats()), [])
  assert.deepEqual(ids(checkSupernovaUnlocks([def('first_supernova')], stats({ supernovaCount: 2 }))), [
    'first_supernova',
  ])
})

test('supernova_N counts supernovas unlocked in the same batch', () => {
  const definitions = [def('posts_10'), def('supernova_10')]
  // 9 already held + posts_10 in this batch reaches the threshold of 10
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ postCount: 10, supernovaCount: 9 }))), [
    'posts_10',
    'supernova_10',
  ])
  // Without the batch unlock, 9 held is not enough
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ postCount: 0, supernovaCount: 9 })), [])
})

test('supernova_N listed first does not count a later same-batch unlock', () => {
  // Sequential semantics: the meta definition is evaluated before posts_10
  // has been added to the batch, so 9 held + 0 in batch is below the threshold
  const definitions = [def('supernova_10'), def('posts_10')]
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ postCount: 10, supernovaCount: 9 }))), ['posts_10'])
})

test('unknown definition ids never unlock', () => {
  const definitions = [def('first_teaser'), def('first_image')]
  assert.deepEqual(checkSupernovaUnlocks(definitions, stats({ event: 'first_teaser', postCount: 100 })), [])
})

test('empty definitions yield no unlocks and results keep definition order', () => {
  assert.deepEqual(checkSupernovaUnlocks([], stats({ postCount: 100 })), [])
  const definitions = [def('posts_100'), def('posts_10'), def('first_post')]
  assert.deepEqual(ids(checkSupernovaUnlocks(definitions, stats({ postCount: 100 }))), [
    'posts_100',
    'posts_10',
    'first_post',
  ])
})
