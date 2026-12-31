import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { generateSecretKey, getPublicKey, nip19, type Event, type Filter } from './nostrPrimitives'
import { createSimplePoolRelayTransport } from './simplePoolRelayTransport'
import type { RelayTransport } from './relayTransport'
import { createClientSettings } from './clientSettings'
import { grantBreznIndexedDbWrites } from './storage'
import {
  IdentityCorruptError,
  IdentityLockedError,
  IdentityPendingError,
  getPasswordSession,
  getPendingPasswordWrappedSk,
  getStoredSkProtection,
  initializeStateCache,
  isIdentityStorageReady,
  isIdentityVaultLocked,
  loadState,
  saveState,
  saveStateDurable,
  runVaultExclusive,
  setIdentityVaultLocked,
  setPasswordSession,
  setPendingPasswordWrappedSk,
  unlockIdentityVault,
  whenIdentityReady,
} from './identityStore'
import { createDmClient } from './dmClient'
import type {
  Conversation,
  DecryptedDM,
  GetConversationsOptions,
  GetDMsWithOptions,
} from './dmClient'
import { createProfileClient } from './profileClient'
import {
  SK_PROTECTION_DEVICE,
  SK_PROTECTION_PASSWORD,
  type SkProtection,
  isPasswordWrappedSk,
  isLegacyPlainSkHex,
  isDeviceWrappedSk,
  wrapSkWithPassword,
  openPasswordSession,
} from './skVault'

/**
 * Bootstrap relay URLs used when the user clears a manual relay list.
 * Brezn never enables outbox mode and never auto-connects profile (NIP-65) relays—traffic stays on relays the user chose or these defaults until they override them.
 */
export const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://offchain.pub',
  'wss://bitcoiner.social',
  'wss://search.nos.today',
  'wss://relay.ditto.pub',
] as const

/** Bump when DEFAULT_RELAYS gains URLs so older saved bootstrap lists pick them up once. */
const BOOTSTRAP_RELAYS_REV = 1

export {
  IdentityCorruptError,
  IdentityLockedError,
  IdentityPendingError,
  getStoredSkProtection,
  identityMaterialMayExistOnDisk,
  isIdentityStorageReady,
  isIdentityVaultLocked,
  lockIdentityVault,
  onIdentityVaultLocked,
  unlockIdentityVault,
  whenIdentityReady,
  whenIdentityStorageSettled,
} from './identityStore'
export type {
  Conversation,
  DecryptedDM,
  GetConversationsOptions,
  GetDMsWithOptions,
} from './dmClient'

/**
 * Main client interface for Nostr operations in Brezn.
 *
 * The client manages:
 * - Identity (auto-created on first use)
 * - Network connections to Nostr relays
 * - Local moderation (blocklist, muted terms)
 * - Feed preferences (geohash length)
 * - Direct messages (NIP-17 gift wrap + NIP-44; legacy NIP-04 still readable)
 * - Profile metadata
 *
 * All state is persisted to localStorage/IndexedDB and survives page reloads.
 */
export type BreznNostrClient = {
  /**
   * Get public identity (pubkey and npub).
   * Identity is auto-created on first run if it doesn't exist.
   * @returns Public identity with hex pubkey and bech32-encoded npub
   */
  getPublicIdentity(): { pubkey: string; npub: string }

  /**
   * Get private identity (secret key and nsec).
   * ⚠️ Never share the nsec - it gives full control over the identity.
   * @returns Private identity with hex secret key and bech32-encoded nsec
   */
  getPrivateIdentity(): { skHex: string; nsec: string }

  /**
   * Publish a Nostr event to all configured relays.
   * @param event - Event data (kind, content, tags)
   * @returns Promise resolving to event ID when at least one relay accepts it
   * @throws If all relays reject the event
   */
  publish(event: Pick<Event, 'kind' | 'content' | 'tags'>): Promise<string>

  /**
   * Subscribe to Nostr events matching a filter.
   * Subscriptions are automatically staggered to avoid relay rate limits.
   *
   * @param filter - Nostr filter (kinds, authors, tags, etc.)
   * @param opts - Callbacks for events, EOSE, and close events
   * @returns Unsubscribe function - call to close the subscription
   *
   * @example
   * ```ts
   * const unsub = client.subscribe(
   *   { kinds: [1], '#g': ['u0m'] },
   *   { onevent: (evt) => console.log(evt) }
   * )
   * // Later: unsub()
   * ```
   */
  subscribe(
    filter: Filter,
    opts: {
      onevent: (evt: Event) => void
      oneose?: () => void
      onclose?: (reasons: string[]) => void
      immediate?: boolean
    },
  ): () => void

  /**
   * Subscribe with multiple filters merged into one REQ per relay (NIP-01 filter array).
   * Prefer this over multiple `subscribe` calls for the same logical fetch (feed multi-cell,
   * DMs, etc.) to avoid relay limits like "too many concurrent REQs" and reduce latency.
   */
  subscribeGrouped(
    filters: Filter[],
    opts: {
      onevent: (evt: Event) => void
      oneose?: () => void
      onclose?: (reasons: string[]) => void
      /** If set, pin this relay set (e.g. NIP-50-capable relays). Default: `getRelays()`. */
      relayUrls?: string[]
    },
    traceLabel?: string,
  ): () => void

  /**
   * Relay URLs used for subscriptions and publish.
   * Exactly this list (or bootstrap defaults when the user cleared overrides)—never silent additions via outbox or NIP-65 auto-connect.
   */
  getRelays(): string[]

  /**
   * Resolves when at least one configured relay is connected, or when `timeoutMs` elapses.
   * Used by id lookups so a cold start does not treat "still connecting" as a miss.
   */
  whenRelaysReady(timeoutMs?: number): Promise<boolean>

  /** Pin a manual relay list (normalized, max 30, persisted). */
  setRelays(relays: string[]): void

  /** Clear manual list; restores bootstrap relays above—still fixed URLs only. */
  clearRelayOverrides(): void

  /**
   * Get muted keyword terms (blocklist).
   * Terms are normalized (lowercase, trimmed, deduplicated).
   * @returns Array of normalized terms (max 200)
   */
  getMutedTerms(): string[]

  /**
   * Set muted keyword terms. Posts containing these terms are filtered out.
   * @param terms - Array of terms to mute (will be normalized)
   */
  setMutedTerms(terms: string[]): void

  /**
   * Get list of blocked user pubkeys.
   * @returns Array of 64-character hex pubkeys (max 1000)
   */
  getBlockedPubkeys(): string[]

  /**
   * Set blocked user pubkeys. Posts from these users are filtered out.
   * Blocklist is stored locally and not automatically shared with relays.
   * Blocklist is only shared with relays via NIP-56 report events when a report reason is provided.
   * @param pubkeys - Array of pubkeys (invalid ones are filtered out)
   * @returns Promise that resolves when the block list is saved
   */
  setBlockedPubkeys(pubkeys: string[]): Promise<void>

  /**
   * Pubkeys whose posts are mixed into the chronological feed (local list, not kind 3).
   */
  getFollowedPubkeys(): string[]

  /**
   * Replace the follow list. Invalid entries are dropped; blocked pubkeys are omitted.
   */
  setFollowedPubkeys(pubkeys: string[]): void

  /**
   * Get geohash length for feed queries (0-5).
   * - 0: Global geotagged feed (`#g` = 32 one-char prefixes, plus a second local filter for length≥2 prefixes)
   * - 1: ~5000km × ~2500km per cell (largest)
   * - 2: ~1250km × ~625km per cell (default)
   * - 3: ~156km × ~78km per cell
   * - 4: ~39km × ~19km per cell
   * - 5: ~4.9km × ~4.9km per cell (smallest, most precise)
   *
   * @returns Geohash length (0-5), default: 2
   */
  getGeohashLength(): number

  /**
   * Set geohash length for feed queries.
   * @param length - Geohash length (0-5), will be clamped to valid range. 0 = global geotagged feed.
   */
  setGeohashLength(length: number): void

  /**
   * Get media upload endpoint URL.
   * Returns default NIP-96 server if not configured.
   * @returns Endpoint URL or undefined if disabled
   */
  getMediaUploadEndpoint(): string | undefined

  /**
   * Set media upload endpoint URL.
   * @param endpoint - Endpoint URL, or null to disable
   */
  setMediaUploadEndpoint(endpoint: string | null): void

  /**
   * Get theme preference ('light' or 'dark').
   * @returns Theme preference, default: 'light'
   */
  getTheme(): 'light' | 'dark'

  /**
   * Set theme preference.
   * @param theme - 'light' or 'dark'
   */
  setTheme(theme: 'light' | 'dark'): void

  /**
   * Send an encrypted direct message (NIP-17 / NIP-44 gift wrap).
   * Publishes wraps to the recipient and a self-copy for the sender.
   * @param recipientPubkey - Recipient's public key (64 hex chars)
   * @param content - Plaintext message content
   * @returns Promise resolving to the inner rumor event ID
   */
  sendDM(recipientPubkey: string, content: string): Promise<string>

  /**
   * Decrypt a direct message event (NIP-17 gift wrap or legacy NIP-04 kind 4).
   * @param event - Encrypted DM event (kind 1059 or kind 4)
   * @returns Decrypted plaintext
   * @throws If decryption fails
   */
  decryptDM(event: Event): string

  /**
   * Decrypt and normalize a DM wire event into the logical message used by the UI.
   * @returns Parsed DM, or `null` if the event is not a decryptable Brezn DM
   */
  interpretDM(event: Event): (DecryptedDM & { otherPubkey: string }) | null

  /**
   * Get list of conversations (unique DM partners).
   * Returns conversations sorted by last message time (newest first).
   * @param options - Optional `onProgress` to update the UI as each relay completes (faster first paint).
   * @returns Promise resolving to array of conversations
   */
  getConversations(options?: GetConversationsOptions): Promise<Conversation[]>

  /**
   * Get all direct messages with a specific user.
   * Returns messages sorted by time (oldest first).
   * @param pubkey - Other user's pubkey
   * @param options - Optional `onProgress` so the thread UI can render before every relay finishes.
   * @returns Promise resolving to array of decrypted DMs
   */
  getDMsWith(pubkey: string, options?: GetDMsWithOptions): Promise<DecryptedDM[]>

  /**
   * Update profile metadata (kind 0 event).
   * @param metadata - Profile data (name, displayName, picture, about)
   * @returns Promise resolving to event ID
   */
  updateProfile(metadata: {
    name?: string
    displayName?: string
    picture?: string
    about?: string
  }): Promise<string>

  /**
   * Get own profile metadata from relays.
   * @returns Promise resolving to profile data or null if not found
   */
  getMyProfile(): Promise<{
    name?: string
    displayName?: string
    picture?: string
    about?: string
  } | null>

  /**
   * Set identity from an nsec (bech32-encoded secret key).
   * This will replace the current identity. Use with caution!
   * @param nsec - Bech32-encoded secret key (starts with "nsec1...")
   * @throws If nsec is invalid or cannot be decoded
   */
  setIdentity(nsec: string): void

  /**
   * Replace the current identity with a newly generated keypair.
   * Old notes and DMs stay on the network under the previous pubkey; this device can no longer sign as that identity.
   */
  rotateIdentity(): { pubkey: string; npub: string }

  /**
   * Flush in-memory state to localStorage / IndexedDB (e.g. after location consent ensures storage is ready).
   */
  persistStateNow(): void

  /** Whether the secret key requires a password unlock for this session. */
  isSecretKeyLocked(): boolean

  /** Current at-rest protection mode (`device` default, or optional `password`). */
  getSkProtection(): SkProtection

  /** Unlock password-protected secret key for this session. */
  unlockSecretKey(password: string): Promise<void>

  /**
   * Enable optional password protection (default off). Re-wraps the current secret key.
   * There is no password reset — only a prior nsec backup can recover a forgotten password.
   */
  enablePasswordProtection(password: string): Promise<void>

  /** Change the vault password (requires current password). */
  changePasswordProtection(currentPassword: string, newPassword: string): Promise<void>

  /** Disable password protection and return to device-bound wrapping (requires current password). */
  disablePasswordProtection(password: string): Promise<void>

  /**
   * Reveal nsec after verifying the vault password when password protection is enabled.
   * When device-only protection is used, returns the nsec without a password.
   */
  revealNsec(password?: string): Promise<string>
}

/** Opt-in to Brezn disk persistence (consent flag + LS / encrypted IDB) and flush current in-memory state. */
export function grantDiskPersistenceAndFlushState(
  client: Pick<BreznNostrClient, 'persistStateNow'>,
): void {
  grantBreznIndexedDbWrites()
  client.persistStateNow()
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

function normalizeRelayUrlStrict(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) throw new Error('Failed to add relay: URL cannot be empty')
  let u: URL
  try {
    u = new URL(trimmed)
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    throw new Error(`Failed to add relay: ${detail}`, { cause: e })
  }
  if (u.protocol !== 'wss:') {
    const proto = u.protocol ? u.protocol.slice(0, -1) : 'missing'
    throw new Error(`Failed to add relay: use encrypted WebSocket URL (wss://), not ${proto}`)
  }
  u.username = ''
  u.password = ''
  u.hash = ''
  u.search = ''
  const s = u.toString()
  return s.endsWith('/') ? s.slice(0, -1) : s
}

function normalizeRelayUrl(input: string): string | null {
  try {
    return normalizeRelayUrlStrict(input)
  } catch {
    return null
  }
}

/** Validates and normalizes a relay URL for settings UI; throws like `setIdentity` with a clear message. */
export function parseRelayUrlOrThrow(input: string): string {
  return normalizeRelayUrlStrict(input)
}

function normalizeRelays(relays: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const r of relays) {
    const norm = normalizeRelayUrl(r)
    if (!norm) continue
    const key = norm.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(norm)
  }
  return out.slice(0, 30)
}

function relayListKey(url: string): string {
  return url.replace(/\/+$/, '').toLowerCase()
}

/** Older saved bootstrap lists (subset of DEFAULT_RELAYS) gain new default URLs once. */
function mergeMissingBootstrapRelays(stored: string[]): string[] {
  const current = normalizeRelays(stored)
  if (current.length === 0) return current
  const defaultKeys = new Set(DEFAULT_RELAYS.map((u) => relayListKey(u)))
  if (!current.every((u) => defaultKeys.has(relayListKey(u)))) return current
  const seen = new Set(current.map((u) => relayListKey(u)))
  const out = [...current]
  for (const d of DEFAULT_RELAYS) {
    const k = relayListKey(d)
    if (seen.has(k)) continue
    if (out.length >= 30) break
    const norm = normalizeRelayUrl(d)
    if (!norm) continue
    seen.add(k)
    out.push(norm)
  }
  return out
}

/**
 * Creates a new Nostr client instance.
 *
 * The client is a singleton-like instance that manages:
 * - WebSocket connections to relays (via the relay transport)
 * - Active subscriptions with automatic cleanup
 * - Persistent state (identity, settings) in localStorage/IndexedDB
 *
 * Each call creates a new instance. The app hook keeps one instance for the session.
 *
 * @returns BreznNostrClient instance
 */
export function createNostrClient(
  transport: RelayTransport = createSimplePoolRelayTransport(DEFAULT_RELAYS),
): BreznNostrClient {
  type ActiveSub = {
    id: string
    filters: Filter | Filter[]
    opts: {
      onevent: (evt: Event) => void
      oneose?: () => void
      onclose?: (reasons: string[]) => void
      immediate?: boolean
    }
    closer: (() => void) | null
    /** When set, restarts stay on this relay subset (NIP-50 search). */
    pinnedRelayUrls?: string[]
    stagger: boolean
  }

  function closeSubSafely(closer: (() => void) | null, _reason: string): void {
    if (!closer) return
    try {
      closer()
    } catch {
      // Ignore (e.g. subscription already stopped)
    }
  }

  const activeSubs = new Map<string, ActiveSub>()
  let subSeq = 0
  let pendingSubs: Array<{ id: string; s: ActiveSub; delay: number }> = []
  let subSchedulerTimeout: ReturnType<typeof setTimeout> | null = null

  function scheduleSubscription(s: ActiveSub, delay: number) {
    pendingSubs.push({ id: s.id, s, delay })
    // Keep order correct even when items are added while a timer is already running.
    pendingSubs.sort((a, b) => a.delay - b.delay)
    if (subSchedulerTimeout) return // Already scheduling

    const processNext = () => {
      if (pendingSubs.length === 0) {
        subSchedulerTimeout = null
        return
      }

      const next = pendingSubs.shift()!
      startOrRestartSub(next.s, 'subscribe')

      if (pendingSubs.length > 0) {
        const nextDelay = pendingSubs[0].delay - next.delay
        subSchedulerTimeout = setTimeout(processNext, Math.max(0, nextDelay))
      } else {
        subSchedulerTimeout = null
      }
    }

    subSchedulerTimeout = setTimeout(processNext, delay)
  }

  function clearPendingSubscriptions() {
    pendingSubs = []
    if (subSchedulerTimeout) {
      clearTimeout(subSchedulerTimeout)
      subSchedulerTimeout = null
    }
  }

  const RELAY_READY_POLL_MS = 50
  const RELAY_READY_DEFAULT_TIMEOUT_MS = 8000

  async function whenRelaysReady(timeoutMs = RELAY_READY_DEFAULT_TIMEOUT_MS): Promise<boolean> {
    if (!transport.liveConnectionsEnabled) return true
    if (getRelays().length === 0) return false
    const deadline = Date.now() + Math.max(0, timeoutMs)
    while (Date.now() < deadline) {
      if (transport.connectedRelayCount() > 0) return true
      await new Promise((resolve) => {
        globalThis.setTimeout(resolve, RELAY_READY_POLL_MS)
      })
    }
    return transport.connectedRelayCount() > 0
  }

  function ensureBootstrapRelays(): void {
    const s = loadState()
    const stored = s.settings?.relays
    if (!Array.isArray(stored) || stored.length === 0) return
    const prev = normalizeRelays(stored)
    const rev = s.settings?.bootstrapRelaysRev ?? 0
    if (rev >= BOOTSTRAP_RELAYS_REV) return
    const merged = mergeMissingBootstrapRelays(prev)
    saveState({
      settings: { ...s.settings, relays: merged, bootstrapRelaysRev: BOOTSTRAP_RELAYS_REV },
    })
    transport.pinRelayUrls(merged)
  }

  function getRelays(): string[] {
    const s = loadState()
    const stored = s.settings?.relays
    if (Array.isArray(stored)) {
      if (stored.length === 0) return []
      return normalizeRelays(stored)
    }
    const poolUrls = transport.poolUrls()
    if (poolUrls.length > 0) return poolUrls
    return [...DEFAULT_RELAYS]
  }

  function setRelays(relays: string[]) {
    const norm = normalizeRelays(relays)
    const s = loadState()
    saveState({
      settings: { ...s.settings, relays: norm, bootstrapRelaysRev: BOOTSTRAP_RELAYS_REV },
    })
    transport.pinRelayUrls(norm)
    transport.connect()
    resubscribeAll('relays-changed')
  }

  function clearRelayOverrides() {
    const s = loadState()
    const settings = { ...s.settings }
    delete settings.relays
    saveState({ settings })
    transport.pinRelayUrls([...DEFAULT_RELAYS])
    transport.connect()
    resubscribeAll('relays-auto')
  }

  function relaysForSub(s: ActiveSub): string[] {
    if (s.pinnedRelayUrls) return normalizeRelays(s.pinnedRelayUrls)
    return getRelays()
  }

  function startOrRestartSub(s: ActiveSub, reason: string) {
    // Close old subscription first, but don't wait (non-blocking)
    const oldCloser = s.closer
    if (oldCloser) {
      s.closer = null
      closeSubSafely(oldCloser, `brezn:${reason}`)
    }
    if (!activeSubs.has(s.id)) return
    const relays = relaysForSub(s)
    if (relays.length === 0) {
      s.closer = null
      s.opts.onclose?.(['No relays configured'])
      return
    }
    const closer = transport.subscribe({
      filters: s.filters,
      subId: s.id,
      relayUrls: relays,
      onEvent: s.opts.onevent,
      onEose: s.opts.oneose,
      onClose: (reasons) => {
        s.opts.onclose?.(reasons)
      },
    })
    if (!activeSubs.has(s.id)) {
      closeSubSafely(closer, 'ui-unsubscribe')
      return
    }
    s.closer = closer
  }

  function resubscribeAll(reason = 'manual') {
    // Drop staggered starts so a later timer cannot restart a sub we just started.
    clearPendingSubscriptions()
    for (const s of activeSubs.values()) startOrRestartSub(s, reason)
  }

  // best-effort: when network comes back, restart subs
  // Note: We DON'T resubscribe on visibilitychange because:
  // 1. The relay pool handles reconnection automatically
  // 2. Resubscribing all subscriptions at once causes "too many concurrent REQs"
  // 3. The subscriptions are still active, just paused
  if (typeof window !== 'undefined') {
    let resubscribeTimeout: ReturnType<typeof setTimeout> | null = null
    window.addEventListener('online', () => {
      // Only resubscribe when network comes back online
      // Debounce to avoid multiple rapid online/offline events
      if (resubscribeTimeout) clearTimeout(resubscribeTimeout)
      resubscribeTimeout = setTimeout(() => {
        resubscribeAll('online')
        resubscribeTimeout = null
      }, 2000)
    })
  }

  function ensureIdentity(): { skHex: string; pubkey: string; npub: string } {
    const s = loadState()
    let skHex = s.skHex

    if (isIdentityVaultLocked() || (skHex && isPasswordWrappedSk(skHex) && !getPasswordSession())) {
      throw new IdentityLockedError()
    }

    if (skHex && isDeviceWrappedSk(skHex)) {
      if (!isIdentityStorageReady()) {
        void initializeStateCache()
        throw new IdentityPendingError()
      }
      throw new IdentityCorruptError()
    }

    if (skHex && isPasswordWrappedSk(skHex)) {
      throw new IdentityLockedError()
    }

    if (skHex && !isLegacyPlainSkHex(skHex)) {
      // Unrecognized encoding: refuse to overwrite with a new random key.
      throw new IdentityCorruptError()
    }

    if (!skHex) {
      if (isIdentityVaultLocked() || getPendingPasswordWrappedSk()) {
        throw new IdentityLockedError()
      }
      // Never mint until IndexedDB init has finished — LS may be empty while IDB still holds skHex.
      if (!isIdentityStorageReady()) {
        void initializeStateCache()
        throw new IdentityPendingError()
      }
      // Init finished but metadata without secret: refuse to clobber; require nsec import.
      if (s.pubkey || s.npub || s.skProtection === SK_PROTECTION_PASSWORD) {
        throw new IdentityCorruptError(
          'Identity metadata is present but the secret key is missing from storage. Import an nsec backup to recover.',
        )
      }
      // First run / confirmed empty storage — generate once
      const sk = generateSecretKey()
      skHex = bytesToHex(sk)
      const pubkey = getPublicKey(sk)
      const npub = nip19.npubEncode(pubkey)
      saveState({ skHex, pubkey, npub, skProtection: SK_PROTECTION_DEVICE })
      return { skHex, pubkey, npub }
    }

    try {
      const pubkey = getPublicKey(hexToBytes(skHex))
      const npub = nip19.npubEncode(pubkey)
      if (s.pubkey !== pubkey || s.npub !== npub) saveState({ pubkey, npub })
      return { skHex, pubkey, npub }
    } catch (error) {
      console.warn('Invalid secret key bytes; refusing to overwrite stored material:', error)
      throw new IdentityCorruptError()
    }
  }

  function getPublicIdentity(): { pubkey: string; npub: string } {
    const s = loadState()
    if (isIdentityVaultLocked()) {
      if (s.pubkey && s.npub) return { pubkey: s.pubkey, npub: s.npub }
      const session = getPasswordSession()
      if (getPendingPasswordWrappedSk() && session) {
        const pubkey = getPublicKey(hexToBytes(session.skHex))
        return { pubkey, npub: nip19.npubEncode(pubkey) }
      }
      throw new IdentityLockedError()
    }
    if (s.pubkey && s.npub && !isLegacyPlainSkHex(s.skHex)) {
      // Public identity is known; signing waits until the secret is usable.
      return { pubkey: s.pubkey, npub: s.npub }
    }
    const { pubkey, npub } = ensureIdentity()
    return { pubkey, npub }
  }

  function getPrivateIdentity(): { skHex: string; nsec: string } {
    const { skHex } = ensureIdentity()
    const nsec = nip19.nsecEncode(hexToBytes(skHex))
    return { skHex, nsec }
  }

  function isSecretKeyLocked(): boolean {
    return isIdentityVaultLocked()
  }

  function getSkProtection(): SkProtection {
    return getStoredSkProtection()
  }

  async function unlockSecretKey(password: string): Promise<void> {
    await unlockIdentityVault(password)
    ensureIdentity()
    resubscribeAll('identity-unlocked')
  }

  async function enablePasswordProtection(password: string): Promise<void> {
    await runVaultExclusive(async () => {
      const { skHex, pubkey, npub } = ensureIdentity()
      const wrapped = await wrapSkWithPassword(skHex, password)
      const session = await openPasswordSession(wrapped, password)
      setPasswordSession(session)
      setPendingPasswordWrappedSk(wrapped)
      setIdentityVaultLocked(false)
      await saveStateDurable({
        skHex,
        pubkey,
        npub,
        skProtection: SK_PROTECTION_PASSWORD,
      })
    })
  }

  async function changePasswordProtection(
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    await runVaultExclusive(async () => {
      const wrapped = getPendingPasswordWrappedSk()
      if (!wrapped || getStoredSkProtection() !== SK_PROTECTION_PASSWORD) {
        throw new Error('Password protection is not enabled')
      }
      const skHex = (await openPasswordSession(wrapped, currentPassword)).skHex
      const newWrapped = await wrapSkWithPassword(skHex, newPassword)
      const session = await openPasswordSession(newWrapped, newPassword)
      setPasswordSession(session)
      setPendingPasswordWrappedSk(newWrapped)
      setIdentityVaultLocked(false)
      const pubkey = getPublicKey(hexToBytes(skHex))
      const npub = nip19.npubEncode(pubkey)
      await saveStateDurable({
        skHex,
        pubkey,
        npub,
        skProtection: SK_PROTECTION_PASSWORD,
      })
    })
  }

  async function disablePasswordProtection(password: string): Promise<void> {
    await runVaultExclusive(async () => {
      const wrapped = getPendingPasswordWrappedSk()
      if (!wrapped && getStoredSkProtection() !== SK_PROTECTION_PASSWORD) {
        throw new Error('Password protection is not enabled')
      }
      const blob = wrapped ?? (isPasswordWrappedSk(loadState().skHex) ? loadState().skHex! : null)
      if (!blob) throw new Error('Password protection is not enabled')
      const skHex = (await openPasswordSession(blob, password)).skHex
      setPasswordSession(null)
      setPendingPasswordWrappedSk(null)
      setIdentityVaultLocked(false)
      const pubkey = getPublicKey(hexToBytes(skHex))
      const npub = nip19.npubEncode(pubkey)
      await saveStateDurable({
        skHex,
        pubkey,
        npub,
        skProtection: SK_PROTECTION_DEVICE,
      })
    })
  }

  async function revealNsec(password?: string): Promise<string> {
    if (getStoredSkProtection() === SK_PROTECTION_PASSWORD) {
      if (!password) throw new Error('Password required to reveal nsec')
      const wrapped = getPendingPasswordWrappedSk()
      if (!wrapped) throw new Error('Password-protected key missing')
      const skHex = (await openPasswordSession(wrapped, password)).skHex
      return nip19.nsecEncode(hexToBytes(skHex))
    }
    const { nsec } = getPrivateIdentity()
    return nsec
  }

  async function publish(input: Pick<Event, 'kind' | 'content' | 'tags'>): Promise<string> {
    const { skHex } = ensureIdentity()
    const relays = getRelays()
    if (relays.length === 0) {
      throw new Error('No relays configured')
    }
    return transport.publishUnsigned(
      {
        kind: input.kind,
        content: input.content,
        tags: input.tags,
        created_at: nowSec(),
      },
      skHex,
      relays,
    )
  }

  function subscribe(
    filter: Filter,
    opts: {
      onevent: (evt: Event) => void
      oneose?: () => void
      onclose?: (reasons: string[]) => void
      immediate?: boolean
    },
  ): () => void {
    const id = `sub_${++subSeq}`
    const s: ActiveSub = { id, filters: filter, opts, closer: null, stagger: !opts.immediate }
    activeSubs.set(id, s)

    // Stagger subscriptions to avoid "too many concurrent REQs"; feed (immediate) always starts at once
    let staggered = 0
    for (const sub of activeSubs.values()) {
      if (sub.stagger) staggered += 1
    }
    const delay = opts.immediate ? 0 : staggered <= 1 ? 0 : (staggered - 1) * 200

    if (delay === 0) {
      startOrRestartSub(s, 'subscribe')
    } else {
      scheduleSubscription(s, delay)
    }

    return () => {
      activeSubs.delete(id)
      // Remove from pending if not yet started
      pendingSubs = pendingSubs.filter((p) => p.id !== id)
      if (s.closer) {
        closeSubSafely(s.closer, 'ui-unsubscribe')
        s.closer = null
      }
    }
  }

  /**
   * One subscription with multiple filters across the configured relay set (one REQ per relay).
   */
  function subscribeGrouped(
    filters: Filter[],
    opts: {
      onevent: (evt: Event) => void
      oneose?: () => void
      onclose?: (reasons: string[]) => void
      relayUrls?: string[]
    },
    traceLabel = 'grouped',
  ): () => void {
    const pinned = opts.relayUrls ? normalizeRelays(opts.relayUrls) : undefined
    const relays = pinned ?? getRelays()
    if (relays.length === 0 || filters.length === 0) {
      opts.onclose?.(['No relays configured'])
      return () => {}
    }
    const id = `brezn-${traceLabel}-${++subSeq}`
    const s: ActiveSub = {
      id,
      filters,
      opts,
      closer: null,
      pinnedRelayUrls: pinned,
      stagger: false,
    }
    activeSubs.set(id, s)
    startOrRestartSub(s, 'subscribe-grouped')
    return () => {
      activeSubs.delete(id)
      if (s.closer) {
        closeSubSafely(s.closer, 'ui-unsubscribe')
        s.closer = null
      }
    }
  }

  const settings = createClientSettings({
    load: loadState,
    save: saveState,
    selfPubkey: () => {
      try {
        return ensureIdentity().pubkey
      } catch {
        return ''
      }
    },
  })
  const {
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
  } = settings

  async function publishSigned(event: Event, relayUrls?: readonly string[]): Promise<string> {
    const relays = [...(relayUrls ?? getRelays())]
    if (relays.length === 0) {
      throw new Error('No relays configured')
    }
    return transport.publishSigned(event, relays)
  }

  const profileClient = createProfileClient({
    ensureIdentity,
    subscribe,
    publish,
    nowSec,
  })
  const { getMyProfile, updateProfile, clearLastPublishedKind0 } = profileClient

  const dmClient = createDmClient({
    ensureIdentity,
    whenIdentityReady,
    subscribe,
    publish,
    publishSigned,
    getRelays,
    transport,
    parseRelayUrlOrThrow,
  })
  const { sendDM, decryptDM, interpretDM, getConversations, getDMsWith } = dmClient

  function applyIdentityFromSkHex(skHex: string): { pubkey: string; npub: string } {
    const pubkey = getPublicKey(hexToBytes(skHex))
    const npub = nip19.npubEncode(pubkey)
    // Keep password protection mode if enabled; re-wrap on next persist via session.
    const protection = getStoredSkProtection()
    const session = getPasswordSession()
    if (protection === SK_PROTECTION_PASSWORD && session) {
      setPasswordSession({ ...session, skHex })
    } else {
      setPasswordSession(null)
      setPendingPasswordWrappedSk(null)
      setIdentityVaultLocked(false)
    }
    saveState({
      skHex,
      pubkey,
      npub,
      skProtection:
        protection === SK_PROTECTION_PASSWORD ? SK_PROTECTION_PASSWORD : SK_PROTECTION_DEVICE,
    })
    clearLastPublishedKind0()
    resubscribeAll('identity-changed')
    return { pubkey, npub }
  }

  function setIdentity(nsec: string): void {
    const trimmed = nsec.trim()
    if (!trimmed) {
      throw new Error('nsec cannot be empty')
    }

    try {
      // Decode nsec (bech32) to get the secret key bytes
      const decoded = nip19.decode(trimmed)
      if (decoded.type !== 'nsec') {
        throw new Error('Invalid nsec: must start with "nsec1"')
      }

      const skBytes = decoded.data
      const skHex = bytesToHex(skBytes)

      // Validate: secret key should be 32 bytes (64 hex chars)
      if (skHex.length !== 64) {
        throw new Error('Invalid nsec: secret key must be 32 bytes')
      }

      applyIdentityFromSkHex(skHex)
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`Failed to import nsec: ${error.message}`, { cause: error })
      }
      throw new Error('Failed to import nsec: Invalid format', { cause: error })
    }
  }

  function rotateIdentity(): { pubkey: string; npub: string } {
    const skHex = bytesToHex(generateSecretKey())
    return applyIdentityFromSkHex(skHex)
  }

  // Ensure identity exists immediately unless vault-locked or decrypt still pending.
  if (!isIdentityVaultLocked()) {
    try {
      ensureIdentity()
    } catch (e) {
      if (
        !(e instanceof IdentityPendingError) &&
        !(e instanceof IdentityCorruptError) &&
        !(e instanceof IdentityLockedError)
      ) {
        throw e
      }
      // Signing waits until storage decrypt finishes, unlock, or nsec import.
    }
  }
  ensureBootstrapRelays()
  transport.pinRelayUrls([...getRelays()])
  transport.connect()

  return {
    getPublicIdentity,
    getPrivateIdentity,
    publish,
    subscribe,
    subscribeGrouped,
    getRelays,
    whenRelaysReady,
    setRelays,
    clearRelayOverrides,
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
    sendDM,
    decryptDM,
    interpretDM,
    getConversations,
    getDMsWith,
    updateProfile,
    getMyProfile,
    setIdentity,
    rotateIdentity,
    persistStateNow() {
      saveState(loadState())
    },
    isSecretKeyLocked,
    getSkProtection,
    unlockSecretKey,
    enablePasswordProtection,
    changePasswordProtection,
    disablePasswordProtection,
    revealNsec,
  }
}
