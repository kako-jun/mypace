import type { StellaColorCounts } from './stella'

// Supernova achievement definition (mirrors the supernova_definitions table)
export interface SupernovaDefinition {
  id: string
  name: string
  description: string
  category: 'single' | 'cumulative'
  threshold: number
  supernova_color: string
  reward_green: number
  reward_red: number
  reward_blue: number
  reward_purple: number
}

// User statistics the unlock judgment depends on
export interface SupernovaUserStats {
  serialNumber: number | null
  totalStella: number
  totalGivenStella: number
  postCount: number
  supernovaCount: number
  received: StellaColorCounts
  given: StellaColorCounts
  // Supernova IDs the user has already unlocked (skipped by the judgment)
  unlockedIds: ReadonlySet<string>
  // Optional: specific event that triggered the check (e.g., 'first_post')
  event?: string
}

// Pure unlock judgment: return the definitions the user newly unlocks,
// in definition order. Definitions are evaluated sequentially because
// meta achievements (first_supernova, supernova_N) count the supernovas
// being unlocked in the same batch.
export function checkSupernovaUnlocks(
  definitions: readonly SupernovaDefinition[],
  userStats: SupernovaUserStats
): SupernovaDefinition[] {
  const toUnlock: SupernovaDefinition[] = []

  for (const def of definitions) {
    // Skip if already unlocked
    if (userStats.unlockedIds.has(def.id)) continue

    let shouldUnlock = false

    // Check unlock conditions based on supernova ID
    switch (def.id) {
      case 'first_post':
        shouldUnlock = userStats.event === 'first_post' || userStats.postCount > 0
        break
      case 'first_received_stella':
        shouldUnlock = userStats.event === 'first_received_stella' || userStats.totalStella > 0
        break
      case 'first_given_stella':
        shouldUnlock = userStats.event === 'first_given_stella' || userStats.totalGivenStella > 0
        break
      case 'penguin_100':
        shouldUnlock = userStats.serialNumber !== null && userStats.serialNumber <= 100
        break
      case 'penguin_250':
        shouldUnlock = userStats.serialNumber !== null && userStats.serialNumber <= 250
        break
      case 'penguin_500':
        shouldUnlock = userStats.serialNumber !== null && userStats.serialNumber <= 500
        break
      case 'penguin_1000':
        shouldUnlock = userStats.serialNumber !== null && userStats.serialNumber <= 1000
        break
      case 'first_supernova':
        // Unlock if user already has any supernova or is about to unlock one
        shouldUnlock = userStats.supernovaCount > 0 || toUnlock.length > 0
        break
      default: {
        // Handle pattern-based supernovas
        const receivedMatch = def.id.match(/^received_(green|red|blue|purple)_(\d+)$/)
        const givenMatch = def.id.match(/^given_(green|red|blue|purple)_(\d+)$/)
        const postsMatch = def.id.match(/^posts_(\d+)$/)
        const supernovaMatch = def.id.match(/^supernova_(\d+)$/)
        if (receivedMatch) {
          const color = receivedMatch[1] as keyof StellaColorCounts
          const threshold = parseInt(receivedMatch[2], 10)
          shouldUnlock = userStats.received[color] >= threshold
        } else if (givenMatch) {
          const color = givenMatch[1] as keyof StellaColorCounts
          const threshold = parseInt(givenMatch[2], 10)
          shouldUnlock = userStats.given[color] >= threshold
        } else if (postsMatch) {
          const threshold = parseInt(postsMatch[1], 10)
          shouldUnlock = userStats.postCount >= threshold
        } else if (supernovaMatch) {
          // Meta supernova: unlocked N supernovas
          const threshold = parseInt(supernovaMatch[1], 10)
          // Include current batch being unlocked in count
          shouldUnlock = userStats.supernovaCount + toUnlock.length >= threshold
        }
      }
    }

    if (shouldUnlock) {
      toUnlock.push(def)
    }
  }

  return toUnlock
}
