import { DEFAULT_NIP96_SERVER } from './mediaUpload'
import { FOLLOWED_PUBKEYS_MAX } from './constants'
import { normalizeMutedTerms } from './moderation'

export type ClientSettingsSlice = {
  mutedTerms: string[]
  blockedPubkeys: string[]
  followedPubkeys?: string[]
  settings?: {
    geohashLength?: number
    mediaUploadEndpoint?: string
    theme?: 'light' | 'dark'
    relays?: string[]
    bootstrapRelaysRev?: number
  }
}

export type ClientSettingsStore = {
  load: () => ClientSettingsSlice
  save: (patch: Partial<ClientSettingsSlice>) => void
  /** Current identity pubkey, or empty when identity is not readable yet. */
  selfPubkey: () => string
}

const BLOCKED_PUBKEYS_MAX = 1000

export function normalizePubkeyList(pubkeys: string[], max: number): string[] {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const p of pubkeys) {
    const pk = p?.trim().toLowerCase() ?? ''
    if (pk.length !== 64) continue
    if (!/^[0-9a-f]{64}$/.test(pk)) continue
    if (seen.has(pk)) continue
    seen.add(pk)
    normalized.push(pk)
    if (normalized.length >= max) break
  }
  return normalized
}

/** Local moderation and UI preferences. Persistence stays in the client state store. */
export function createClientSettings(store: ClientSettingsStore) {
  function getMutedTerms(): string[] {
    return store.load().mutedTerms ?? []
  }

  function setMutedTerms(terms: string[]): void {
    store.save({ mutedTerms: normalizeMutedTerms(terms) })
  }

  function getBlockedPubkeys(): string[] {
    return store.load().blockedPubkeys ?? []
  }

  async function setBlockedPubkeys(pubkeys: string[]): Promise<void> {
    const normalized = normalizePubkeyList(pubkeys, BLOCKED_PUBKEYS_MAX)
    const blocked = new Set(normalized)
    const followed = (store.load().followedPubkeys ?? []).filter(
      (p) => !blocked.has(p.toLowerCase()),
    )
    store.save({ blockedPubkeys: normalized, followedPubkeys: followed })
  }

  function normalizeFollowedPubkeys(pubkeys: string[]): string[] {
    const blocked = new Set((store.load().blockedPubkeys ?? []).map((p) => p.toLowerCase()))
    const self = store.selfPubkey().trim().toLowerCase()
    return normalizePubkeyList(pubkeys, FOLLOWED_PUBKEYS_MAX).filter(
      (pk) => pk !== self && !blocked.has(pk),
    )
  }

  function getFollowedPubkeys(): string[] {
    return store.load().followedPubkeys ?? []
  }

  function setFollowedPubkeys(pubkeys: string[]): void {
    store.save({ followedPubkeys: normalizeFollowedPubkeys(pubkeys) })
  }

  function getGeohashLength(): number {
    const lenRaw = store.load().settings?.geohashLength
    if (typeof lenRaw === 'number') {
      const len = Math.round(lenRaw)
      if (len === 0) return 0
      if (len >= 1 && len <= 5) return len
    }
    return 2
  }

  function setGeohashLength(length: number): void {
    const settings = store.load().settings
    if (length === 0) {
      store.save({ settings: { ...settings, geohashLength: 0 } })
      return
    }
    const clamped = Math.max(1, Math.min(5, Math.round(length))) as 1 | 2 | 3 | 4 | 5
    store.save({ settings: { ...settings, geohashLength: clamped } })
  }

  function getMediaUploadEndpoint(): string | undefined {
    const v = store.load().settings?.mediaUploadEndpoint
    if (typeof v === 'string') {
      const trimmed = v.trim()
      return trimmed ? trimmed : undefined
    }
    return DEFAULT_NIP96_SERVER
  }

  function setMediaUploadEndpoint(endpoint: string | null): void {
    const settings = store.load().settings
    const next = endpoint === null ? '' : endpoint.trim()
    store.save({ settings: { ...settings, mediaUploadEndpoint: next } })
  }

  function getTheme(): 'light' | 'dark' {
    const theme = store.load().settings?.theme
    if (theme === 'light' || theme === 'dark') return theme
    return 'light'
  }

  function setTheme(theme: 'light' | 'dark'): void {
    const settings = store.load().settings
    store.save({ settings: { ...settings, theme } })
  }

  return {
    getMutedTerms,
    setMutedTerms,
    getBlockedPubkeys,
    setBlockedPubkeys,
    getFollowedPubkeys,
    setFollowedPubkeys,
    getGeohashLength,
    setGeohashLength,
    getMediaUploadEndpoint,
    setMediaUploadEndpoint,
    getTheme,
    setTheme,
  }
}
