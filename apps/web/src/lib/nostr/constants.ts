export const MYPACE_TAG = 'mypace'
export const APP_TITLE = 'MY PACE'
export const AURORA_TAG = 'aurora'
export const MYPACE_URL = 'https://mypace.llll-ll.com'

// Nostr Event Kinds
export const KIND_NOTE = 1
export const KIND_REPOST = 6
export const KIND_LONG_FORM = 30023
export const KIND_MAGAZINE = 30001 // NIP-51 Public Sets (used for magazines)
export const KIND_SINOV_NPC = 42000 // Sinov NPC posts (hidden from other clients)

// Magazine constants
export const MAGAZINE_TAG = 'mypace-magazine'

// タイムライン/検索用リレー（#t + NIP-50 search対応）
// relay.nostr.bandは全機能対応だが502エラーのため除外（復旧後に追加検討）
export const SEARCH_RELAYS = ['wss://search.nos.today']

// 通常タイムライン/メタデータ/プロフィール用リレー（#t, #e, authors対応）
// damus は WebSocket 503、nos.lol は #t:mypace を保持していない時期があるため、
// 実データを持ち書込制限のない日本/汎用リレーを併記して単一障害点を避ける
//
// 先頭は archive relay（#102）。#t:mypace / #t:hanoba の投稿と、その投稿者の kind 0 だけを
// 受け付ける保管用リレーで、一般公開はしない。タグなしイベント（リアクション・削除・
// 未投稿者のプロフィール等）は拒否されるが、publish は Promise.any なので他のリレーが
// 受理すれば成功扱い。共有リンクのリレーヒント(nevent/nprofile)には含めないこと。
export const ARCHIVE_RELAY = 'wss://nostr-keep-relay.kako-jun.workers.dev'

export const GENERAL_RELAYS = [
  ARCHIVE_RELAY,
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://nostr.mom',
  'wss://nostr.oxtr.dev',
  'wss://yabu.me',
  'wss://relay.nostr.wirednet.jp',
]

// querySync の最大待機時間(ms)。死んだ/遅いリレーがあってもタイムライン取得を止めない
export const QUERY_MAX_WAIT_MS = 6000

// 後方互換用（両方を含む）
export const RELAYS = [...SEARCH_RELAYS, ...GENERAL_RELAYS]

// Smart filter: Ad-related tags
export const AD_TAGS = [
  'bitcoin',
  'btc',
  'crypto',
  'eth',
  'ethereum',
  'airdrop',
  'nft',
  'ad',
  'sponsored',
  'giveaway',
  'promo',
]

// Ad keywords (控えめに - 明らかなスパムフレーズのみ)
export const AD_KEYWORDS = ['airdrop', 'giveaway', 'free btc', 'free bitcoin']

// Smart filter: NSFW-related tags (NIP-36準拠の投稿者が自己申告で使うタグ)
export const NSFW_TAGS = [
  'nsfw',
  'r18',
  'r-18',
  'adult',
  'sensitive',
  'nude',
  'porn',
  'xxx',
  'hentai',
  'content-warning',
]

// NSFW keywords
export const NSFW_KEYWORDS: string[] = []
