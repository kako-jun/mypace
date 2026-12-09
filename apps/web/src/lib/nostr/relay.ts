// 直接Nostrリレーに接続してデータを取得
import { SimplePool } from 'nostr-tools/pool'
import type { Filter, Event as NostrEvent } from 'nostr-tools'
import {
  RELAYS,
  SEARCH_RELAYS,
  GENERAL_RELAYS,
  QUERY_MAX_WAIT_MS,
  MYPACE_TAG,
  KIND_NOTE,
  KIND_REPOST,
  KIND_LONG_FORM,
  KIND_SINOV_NPC,
  KIND_MAGAZINE,
  MAGAZINE_TAG,
} from './constants'
import {
  parseStellaTags,
  getTotalStellaCount,
  EMPTY_STELLA_COUNTS,
  parseMagazineEvent,
  type StellaCountsByColor,
} from './events'
import {
  filterBySmartFilters,
  filterByNPC,
  filterByMuteList,
  filterByNgWords,
  filterByNgTags,
  filterByLanguage,
} from './filters'
import type { Event, Profile, ReactionData, ReplyData, RepostData, Magazine } from '../../types'

// グローバルプール（再利用）
let pool: SimplePool | null = null

function getPool(): SimplePool {
  if (!pool) {
    pool = new SimplePool()
  }
  return pool
}

// NostrEvent を Event 型に変換
function toEvent(e: NostrEvent): Event {
  return {
    id: e.id,
    pubkey: e.pubkey,
    created_at: e.created_at,
    kind: e.kind,
    tags: e.tags,
    content: e.content,
    sig: e.sig,
  }
}

// リポストイベント（kind:6）から元イベントをパース
export function parseRepostEvent(event: Event): Event | null {
  if (event.kind !== KIND_REPOST) return null

  // kind:6のcontentには元イベントのJSONが含まれている
  try {
    if (event.content) {
      const parsed = JSON.parse(event.content)
      // 必須フィールドの検証
      if (
        parsed.id &&
        parsed.pubkey &&
        typeof parsed.created_at === 'number' &&
        typeof parsed.kind === 'number' &&
        Array.isArray(parsed.tags) &&
        typeof parsed.content === 'string' &&
        parsed.sig
      ) {
        return {
          id: parsed.id,
          pubkey: parsed.pubkey,
          created_at: parsed.created_at,
          kind: parsed.kind,
          tags: parsed.tags,
          content: parsed.content,
          sig: parsed.sig,
        }
      }
    }
  } catch {
    // JSONパース失敗時はnullを返す
  }
  return null
}

interface FetchTimelineOptions {
  limit?: number
  since?: number
  until?: number
  showAll?: boolean
  langFilter?: string
  hideAds?: boolean
  hideNSFW?: boolean
  hideNPC?: boolean
  mutedPubkeys?: string[]
  ngWords?: string[]
  ngTags?: string[]
  queries?: string[]
  okTags?: string[]
  kinds?: number[]
}

interface FetchTimelineResult {
  events: Event[]
  searchedUntil: number | null
}

// タイムライン取得（直接リレー接続）
export async function fetchTimeline(options: FetchTimelineOptions = {}): Promise<FetchTimelineResult> {
  const {
    limit = 50,
    since = 0,
    until = 0,
    showAll = false,
    langFilter = '',
    hideAds = true,
    hideNSFW = true,
    hideNPC = false,
    mutedPubkeys = [],
    ngWords = [],
    ngTags = [],
    queries = [],
    okTags = [],
    kinds,
  } = options

  const defaultKinds = showAll
    ? [KIND_NOTE, KIND_REPOST, KIND_LONG_FORM]
    : [KIND_NOTE, KIND_REPOST, KIND_LONG_FORM, KIND_SINOV_NPC]
  const targetKinds = kinds ?? defaultKinds

  if (targetKinds.length === 0) {
    return { events: [], searchedUntil: null }
  }

  const p = getPool()

  try {
    // NIP-50: 検索クエリがある場合はリレー側で全文検索
    const searchQuery = queries.filter((q) => q.trim()).join(' ')

    // ベースフィルタ
    const baseFilter: Filter = {
      kinds: targetKinds,
      limit: limit * 2, // フィルタで減る分を考慮
    }
    if (since > 0) {
      baseFilter.since = since
    }
    if (until > 0) {
      baseFilter.until = until
    }

    const allRawEvents: NostrEvent[] = []

    // 1回目: #tフィルタでクエリ（tタグを持つ投稿）
    const tagFilter: Filter = { ...baseFilter }
    if (!showAll) {
      tagFilter['#t'] = okTags.length > 0 ? [MYPACE_TAG, ...okTags] : [MYPACE_TAG]
    } else if (okTags.length > 0) {
      tagFilter['#t'] = okTags
    }
    if (searchQuery) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(tagFilter as any).search = searchQuery
    }

    const useSearchRelays = !!searchQuery
    const tagRelays = useSearchRelays ? SEARCH_RELAYS : GENERAL_RELAYS
    const tagEvents = await p.querySync(tagRelays, tagFilter, { maxWait: QUERY_MAX_WAIT_MS })
    allRawEvents.push(...tagEvents)

    // 2回目: okTagsがある場合、本文内の#tagも検索（NIP-50）
    if (okTags.length > 0) {
      const hashtagSearchQuery = okTags.map((tag) => `#${tag}`).join(' ')
      const fullSearchQuery = searchQuery ? `${searchQuery} ${hashtagSearchQuery}` : hashtagSearchQuery

      const searchFilter: Filter = { ...baseFilter }
      // showAll=falseの場合でもMYPACE_TAGは必要
      if (!showAll) {
        searchFilter['#t'] = [MYPACE_TAG]
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(searchFilter as any).search = fullSearchQuery

      const searchEvents = await p.querySync(SEARCH_RELAYS, searchFilter, { maxWait: QUERY_MAX_WAIT_MS })
      allRawEvents.push(...searchEvents)
    }

    // 重複除去（IDベース）
    const seenIds = new Set<string>()
    const uniqueRawEvents = allRawEvents.filter((e) => {
      if (seenIds.has(e.id)) return false
      seenIds.add(e.id)
      return true
    })

    uniqueRawEvents.sort((a, b) => b.created_at - a.created_at)

    let events = uniqueRawEvents.map(toEvent)

    // クライアント側フィルタ（リレーが対応していないもののみ）
    // ※ okTagsとqueriesはリレー側で処理するためここには含めない
    events = filterByMuteList(events, mutedPubkeys)
    events = filterBySmartFilters(events, hideAds, hideNSFW)
    events = filterByNPC(events, hideNPC)
    events = filterByNgWords(events, ngWords)
    events = filterByNgTags(events, ngTags)

    if (langFilter) {
      events = filterByLanguage(events, langFilter)
    }

    // limit件に切り詰め
    const result = events.slice(0, limit)

    // searchedUntilは「返却するイベントの最古時刻」
    // sliceで切り捨てられたイベントも次回取得できるようにする
    // result が0件の場合はrawEventsの最古を使う（フィルタ後0件でも過去を探れるように）
    const searchedUntil =
      result.length > 0
        ? Math.min(...result.map((e) => e.created_at))
        : uniqueRawEvents.length > 0
          ? Math.min(...uniqueRawEvents.map((e) => e.created_at))
          : null

    return { events: result, searchedUntil }
  } catch (e) {
    console.error('Failed to fetch timeline:', e)
    return { events: [], searchedUntil: null }
  }
}

interface FetchUserEventsOptions {
  limit?: number
  since?: number
  until?: number
  showAll?: boolean
  tags?: string[]
  q?: string[]
  langFilter?: string
  hideAds?: boolean
  hideNSFW?: boolean
  hideNPC?: boolean
  mutedPubkeys?: string[]
  ngWords?: string[]
  ngTags?: string[]
  kinds?: number[]
}

interface FetchUserEventsResult {
  events: Event[]
  searchedUntil: number | null
}

// ユーザー投稿取得（直接リレー接続）
export async function fetchUserEvents(
  pubkey: string,
  options: FetchUserEventsOptions = {}
): Promise<FetchUserEventsResult> {
  const {
    limit = 50,
    since = 0,
    until = 0,
    showAll = false,
    tags = [],
    q = [],
    langFilter = '',
    hideAds = true,
    hideNSFW = true,
    hideNPC = false,
    mutedPubkeys = [],
    ngWords = [],
    ngTags = [],
    kinds,
  } = options

  const defaultKinds = showAll
    ? [KIND_NOTE, KIND_REPOST, KIND_LONG_FORM]
    : [KIND_NOTE, KIND_REPOST, KIND_LONG_FORM, KIND_SINOV_NPC]
  const targetKinds = kinds ?? defaultKinds

  if (targetKinds.length === 0) {
    return { events: [], searchedUntil: null }
  }

  const p = getPool()

  try {
    // NIP-50: 検索クエリがある場合はリレー側で全文検索
    const searchQuery = q.filter((query) => query.trim()).join(' ')

    // ベースフィルタ
    const baseFilter: Filter = {
      kinds: targetKinds,
      authors: [pubkey],
      limit: limit * 2,
    }
    if (since > 0) {
      baseFilter.since = since
    }
    if (until > 0) {
      baseFilter.until = until
    }

    const allRawEvents: NostrEvent[] = []

    // 1回目: #tフィルタでクエリ（tタグを持つ投稿）
    const tagFilter: Filter = { ...baseFilter }
    if (!showAll || tags.length > 0) {
      const tFilter = showAll ? tags : [MYPACE_TAG, ...tags]
      if (tFilter.length > 0) {
        tagFilter['#t'] = tFilter
      }
    }
    if (searchQuery) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(tagFilter as any).search = searchQuery
    }

    const useSearchRelays = !!searchQuery
    const tagRelays = useSearchRelays ? SEARCH_RELAYS : GENERAL_RELAYS
    const tagEvents = await p.querySync(tagRelays, tagFilter, { maxWait: QUERY_MAX_WAIT_MS })
    allRawEvents.push(...tagEvents)

    // 2回目: tagsがある場合、本文内の#tagも検索（NIP-50）
    if (tags.length > 0) {
      const hashtagSearchQuery = tags.map((tag) => `#${tag}`).join(' ')
      const fullSearchQuery = searchQuery ? `${searchQuery} ${hashtagSearchQuery}` : hashtagSearchQuery

      const searchFilter: Filter = { ...baseFilter }
      // showAll=falseの場合でもMYPACE_TAGは必要
      if (!showAll) {
        searchFilter['#t'] = [MYPACE_TAG]
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(searchFilter as any).search = fullSearchQuery

      const searchEvents = await p.querySync(SEARCH_RELAYS, searchFilter, { maxWait: QUERY_MAX_WAIT_MS })
      allRawEvents.push(...searchEvents)
    }

    // 重複除去（IDベース）
    const seenIds = new Set<string>()
    const uniqueRawEvents = allRawEvents.filter((e) => {
      if (seenIds.has(e.id)) return false
      seenIds.add(e.id)
      return true
    })

    uniqueRawEvents.sort((a, b) => b.created_at - a.created_at)

    let events = uniqueRawEvents.map(toEvent)

    // クライアント側フィルタ（リレーが対応していないもののみ）
    // ※ tagsとqはリレー側で処理するためここには含めない
    events = filterByMuteList(events, mutedPubkeys)
    events = filterBySmartFilters(events, hideAds, hideNSFW)
    events = filterByNPC(events, hideNPC)
    events = filterByNgWords(events, ngWords)
    events = filterByNgTags(events, ngTags)

    if (langFilter) {
      events = filterByLanguage(events, langFilter)
    }

    // limit件に切り詰め
    const result = events.slice(0, limit)

    // searchedUntilは「返却するイベントの最古時刻」
    // sliceで切り捨てられたイベントも次回取得できるようにする
    // result が0件の場合はrawEventsの最古を使う（フィルタ後0件でも過去を探れるように）
    const searchedUntil =
      result.length > 0
        ? Math.min(...result.map((e) => e.created_at))
        : uniqueRawEvents.length > 0
          ? Math.min(...uniqueRawEvents.map((e) => e.created_at))
          : null

    return { events: result, searchedUntil }
  } catch (e) {
    console.error('Failed to fetch user events:', e)
    return { events: [], searchedUntil: null }
  }
}

// プロフィール取得（直接リレー接続）
// 戻り値: Profile=取得成功、null=クエリ成功だがプロフィール未設定、キー無し(undefined)=取得失敗（リトライ対象）
export async function fetchProfiles(pubkeys: string[]): Promise<Record<string, Profile | null>> {
  if (pubkeys.length === 0) return {}

  const p = getPool()
  const result: Record<string, Profile | null> = {}

  // ※ ここでnullに初期化しない。クエリ成功後にのみnullを設定する

  try {
    const filter: Filter = {
      kinds: [0], // kind:0 = metadata
      authors: pubkeys,
    }

    const events = await p.querySync(GENERAL_RELAYS, filter, { maxWait: QUERY_MAX_WAIT_MS })

    // 各pubkeyの最新プロフィールを取得
    const latestByPubkey: Record<string, NostrEvent> = {}
    for (const e of events) {
      if (!latestByPubkey[e.pubkey] || e.created_at > latestByPubkey[e.pubkey].created_at) {
        latestByPubkey[e.pubkey] = e
      }
    }

    // クエリ成功時のみ、見つからなかったpubkeyをnull（プロフィール未設定）としてマーク
    // ただし、バッチクエリで結果が0件の場合はレート制限の可能性があるため、nullにしない
    if (events.length > 0 || pubkeys.length === 1) {
      for (const pk of pubkeys) {
        result[pk] = null
      }
    }

    // プロフィールをパース
    for (const [pk, event] of Object.entries(latestByPubkey)) {
      try {
        const content = JSON.parse(event.content)
        result[pk] = {
          name: content.name,
          display_name: content.display_name,
          picture: content.picture,
          about: content.about,
          nip05: content.nip05,
          banner: content.banner,
          website: content.website,
          websites: content.websites,
        }
      } catch {
        // パース失敗はnullのまま
      }
    }
  } catch (e) {
    console.error('Failed to fetch profiles:', e)
    // エラー時はresultを空のまま返す（呼び出し元でundefinedとして扱われ、リトライ対象になる）
  }

  return result
}

// 単一プロフィール取得
export async function fetchUserProfile(pubkey: string): Promise<Profile | null> {
  const profiles = await fetchProfiles([pubkey])
  return profiles[pubkey] || null
}

// イベントをIDで取得（直接リレー接続）
export async function fetchEventById(eventId: string): Promise<Event | null> {
  const p = getPool()

  try {
    const filter: Filter = {
      ids: [eventId],
    }

    const events = await p.querySync(GENERAL_RELAYS, filter, { maxWait: QUERY_MAX_WAIT_MS })
    if (events.length > 0) {
      return toEvent(events[0])
    }
    return null
  } catch (e) {
    console.error('Failed to fetch event by ID:', e)
    return null
  }
}

// 複数イベントをIDで取得
export async function fetchEventsByIds(eventIds: string[]): Promise<Record<string, Event>> {
  if (eventIds.length === 0) return {}

  const p = getPool()
  const result: Record<string, Event> = {}

  try {
    const filter: Filter = {
      ids: eventIds,
    }

    const events = await p.querySync(GENERAL_RELAYS, filter, { maxWait: QUERY_MAX_WAIT_MS })
    for (const e of events) {
      result[e.id] = toEvent(e)
    }
  } catch (e) {
    console.error('Failed to fetch events by IDs:', e)
  }

  return result
}

// 投稿（直接リレー送信 + D1記録）
export async function publishEvent(event: Event): Promise<void> {
  const p = getPool()

  try {
    await Promise.any(p.publish(RELAYS, event as NostrEvent))

    // D1記録が必要なイベントの場合、APIに通知（fire-and-forget）
    // - kind:1 + mypaceタグ → 通し番号登録
    // - kind:1 + eタグ → リプライ通知記録
    // - kind:6 → リポスト通知記録
    // - kind:7 + stellaタグ → ステラ記録
    // - kind:5 → 削除処理
    const needsRecord =
      event.kind === 5 ||
      event.kind === 6 ||
      (event.kind === 7 && event.tags.some((t) => t[0] === 'stella')) ||
      (event.kind === 1 &&
        (event.tags.some((t) => t[0] === 't' && t[1]?.toLowerCase() === MYPACE_TAG) ||
          event.tags.some((t) => t[0] === 'e')))

    if (needsRecord) {
      // 動的インポートでapi.tsを読み込み（循環参照回避）
      import('../api/api').then(({ recordEvent }) => {
        recordEvent(event)
      })
    }
  } catch (e) {
    console.error('Failed to publish event:', e)
    throw e
  }
}

// イベントのメタデータ取得（リアクション、リプライ、リポスト）
export interface EventMetadata {
  reactions: ReactionData
  replies: ReplyData
  reposts: RepostData
}

// stellaタグからカウントと色を取得 (parseStellaTag を使用)

export async function fetchEventMetadata(
  eventIds: string[],
  viewerPubkey?: string
): Promise<Record<string, EventMetadata>> {
  if (eventIds.length === 0) return {}

  const p = getPool()
  const result: Record<string, EventMetadata> = {}

  // 初期化
  for (const id of eventIds) {
    result[id] = {
      reactions: {
        myReaction: false,
        myStella: { ...EMPTY_STELLA_COUNTS },
        myReactionId: null,
        reactors: [],
      },
      replies: { count: 0, replies: [] },
      reposts: { count: 0, myRepost: false },
    }
  }

  try {
    // リアクション（kind:7）、リプライ（kind:1）、リポスト（kind:6）を一括取得
    const filter: Filter = {
      kinds: [7, 1, 6],
      '#e': eventIds,
    }

    const events = await p.querySync(GENERAL_RELAYS, filter, { maxWait: QUERY_MAX_WAIT_MS })

    // リアクションをイベントごとにグループ化し、ユーザーごとに最新のみ保持
    const reactionsByEvent = new Map<
      string,
      Map<string, { pubkey: string; stella: StellaCountsByColor; reactionId: string; createdAt: number }>
    >()

    for (const e of events) {
      const eTag = e.tags.find((t) => t[0] === 'e')
      const targetId = eTag?.[1]
      if (!targetId || !result[targetId]) continue

      if (e.kind === 7) {
        // リアクション
        if (!reactionsByEvent.has(targetId)) {
          reactionsByEvent.set(targetId, new Map())
        }
        const reactorMap = reactionsByEvent.get(targetId)!
        const existing = reactorMap.get(e.pubkey)
        if (!existing || e.created_at > existing.createdAt) {
          const stellaCounts = parseStellaTags(e.tags)
          reactorMap.set(e.pubkey, {
            pubkey: e.pubkey,
            stella: stellaCounts,
            reactionId: e.id,
            createdAt: e.created_at,
          })
        }
      } else if (e.kind === 1) {
        // リプライ（直接の親に紐づける。reply marker優先、なければroot）
        const eTags = e.tags.filter((t) => t[0] === 'e')
        if (eTags.length === 0) continue
        const replyTag = eTags.find((t) => t[3] === 'reply')
        const rootTag = eTags.find((t) => t[3] === 'root') || eTags[0]
        const replyTargetId = (replyTag || rootTag)[1]
        if (result[replyTargetId]) {
          result[replyTargetId].replies.replies.push(toEvent(e))
        }
      } else if (e.kind === 6) {
        // リポスト
        result[targetId].reposts.count++
        if (viewerPubkey && e.pubkey === viewerPubkey) {
          result[targetId].reposts.myRepost = true
        }
      }
    }

    // リアクション結果を構築
    for (const [eventId, reactorMap] of reactionsByEvent) {
      const reactors = Array.from(reactorMap.values()).sort((a, b) => b.createdAt - a.createdAt)
      // totalCount is computed on demand from reactors, not stored
      let myStella: StellaCountsByColor = { ...EMPTY_STELLA_COUNTS }
      let myReactionId: string | null = null
      if (viewerPubkey) {
        const myReaction = reactorMap.get(viewerPubkey)
        if (myReaction) {
          myStella = myReaction.stella
          myReactionId = myReaction.reactionId
        }
      }
      const myReactionExists = getTotalStellaCount(myStella) > 0
      result[eventId].reactions = { myReaction: myReactionExists, myStella, myReactionId, reactors }
    }

    // リプライをソートしてカウント設定
    for (const id of eventIds) {
      result[id].replies.replies.sort((a, b) => a.created_at - b.created_at)
      result[id].replies.count = result[id].replies.replies.length
    }
  } catch (e) {
    console.error('Failed to fetch event metadata:', e)
  }

  return result
}

// エンリッチメント一括取得（md計画通りの関数名）
// - metadata (reactions, replies, reposts) from Nostr
// - profiles from Nostr
// - superMentions from API (D1)
// - views from API (D1) ※追加機能
interface EnrichResult {
  metadata: Record<string, EventMetadata>
  profiles: Record<string, Profile | null>
  superMentions: Record<string, string>
  views: Record<string, { impression: number; detail: number }>
}

export async function fetchEventsEnrich(
  eventIds: string[],
  authorPubkeys: string[],
  superMentionPaths: string[],
  viewerPubkey?: string
): Promise<EnrichResult> {
  if (eventIds.length === 0) {
    return { metadata: {}, profiles: {}, superMentions: {}, views: {} }
  }

  // 動的インポートで循環参照回避
  const { fetchViewsAndSuperMentions } = await import('../api/api')

  // 並列で取得（allSettledで個別の失敗が全体を巻き添えにしないようにする）
  const [metadataResult, profilesResult, viewsResult] = await Promise.allSettled([
    fetchEventMetadata(eventIds, viewerPubkey),
    fetchProfiles(authorPubkeys),
    fetchViewsAndSuperMentions(eventIds, superMentionPaths),
  ])

  const metadata = metadataResult.status === 'fulfilled' ? metadataResult.value : {}
  const profiles = profilesResult.status === 'fulfilled' ? profilesResult.value : {}
  const { views, superMentions } =
    viewsResult.status === 'fulfilled'
      ? viewsResult.value
      : {
          views: {} as Record<string, { impression: number; detail: number }>,
          superMentions: {} as Record<string, string>,
        }

  // profilesをRecord<string, Profile | null>に変換
  // fetchProfilesの結果にキーが存在しない場合（取得失敗）はundefinedのまま保持し、リトライ可能にする
  const profilesFinal: Record<string, Profile | null> = {}
  for (const pk of authorPubkeys) {
    if (pk in profiles) {
      profilesFinal[pk] = profiles[pk]
    }
  }

  return { metadata, profiles: profilesFinal, superMentions, views }
}

// マガジン取得（ユーザーのマガジン一覧）
export async function fetchUserMagazines(pubkey: string): Promise<Magazine[]> {
  const p = getPool()

  try {
    const filter: Filter = {
      kinds: [KIND_MAGAZINE],
      authors: [pubkey],
      '#t': [MAGAZINE_TAG],
    }

    const events = await p.querySync(GENERAL_RELAYS, filter, { maxWait: QUERY_MAX_WAIT_MS })

    // d-tagでグループ化し、各dタグの最新イベントのみを保持（replaceable event）
    const latestByDTag: Record<string, NostrEvent> = {}
    for (const e of events) {
      const dTag = e.tags.find((t) => t[0] === 'd')?.[1]
      if (!dTag) continue
      if (!latestByDTag[dTag] || e.created_at > latestByDTag[dTag].created_at) {
        latestByDTag[dTag] = e
      }
    }

    const magazines: Magazine[] = []
    for (const event of Object.values(latestByDTag)) {
      const magazine = parseMagazineEvent(toEvent(event))
      if (magazine) {
        magazines.push(magazine)
      }
    }

    // 作成日時でソート（新しい順）
    magazines.sort((a, b) => b.createdAt - a.createdAt)

    return magazines
  } catch (e) {
    console.error('Failed to fetch user magazines:', e)
    return []
  }
}

// 単一マガジン取得（pubkeyとslugで）
export async function fetchMagazineBySlug(pubkey: string, slug: string): Promise<Magazine | null> {
  const p = getPool()

  try {
    const filter: Filter = {
      kinds: [KIND_MAGAZINE],
      authors: [pubkey],
      '#d': [slug],
    }

    const events = await p.querySync(GENERAL_RELAYS, filter, { maxWait: QUERY_MAX_WAIT_MS })

    if (events.length === 0) return null

    // 最新のイベントを取得
    const latestEvent = events.reduce((latest, e) => (e.created_at > latest.created_at ? e : latest), events[0])

    return parseMagazineEvent(toEvent(latestEvent))
  } catch (e) {
    console.error('Failed to fetch magazine by slug:', e)
    return null
  }
}
