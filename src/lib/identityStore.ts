import { hexToBytes } from '@noble/hashes/utils'
import { getPublicKey, nip19 } from './nostrPrimitives'
import {
  loadJsonSync,
  saveJsonSync,
  loadEncryptedJson,
  saveEncryptedJson,
  syncBreznIndexedDbWriteConsentFromStorage,
  isBreznStorageConsentGranted,
  noteSkHexDurableInIndexedDb,
  readIndexedDbValue,
  scrubSkHexFromLocalStorageMirror,
} from './storage'
import { IDENTITY_INIT_TIMEOUT_MS, BREZN_APP_STATE_LS_KEY } from './constants'
import {
  SK_PROTECTION_DEVICE,
  SK_PROTECTION_PASSWORD,
  type SkProtection,
  isPasswordWrappedSk,
  isLegacyPlainSkHex,
  isDeviceWrappedSk,
  openPasswordSession,
  rewrapSkWithSession,
  type PasswordSession,
} from './skVault'

const LS_KEY = BREZN_APP_STATE_LS_KEY

export type StoredStateV1 = {
  /**
   * Secret key: plaintext hex only in RAM after unlock/load.
   * On disk: device AES-GCM ciphertext (non-extractable wrap key in IndexedDB),
   * or `v2:pbkdf2:…` when password protection is on. Not written as plaintext.
   */
  skHex?: string
  /** Default `device` (obfuscation; non-extractable wrap key in IndexedDB). Optional `password` vault. */
  skProtection?: SkProtection
  pubkey?: string
  npub?: string
  mutedTerms: string[]
  blockedPubkeys: string[]
  followedPubkeys?: string[]
  settings?: {
    geohashLength?: number // 0-5, default: 2
    mediaUploadEndpoint?: string
    theme?: 'light' | 'dark' // 'light' or 'dark', default: 'light'
    /** If set (including `[]`), Brezn pins this list on the transport. If omitted, bootstrap relays apply. */
    relays?: string[]
    /** Last applied DEFAULT_RELAYS growth merge; custom lists are stamped and left alone. */
    bootstrapRelaysRev?: number
  }
}

export class IdentityLockedError extends Error {
  constructor(message = 'Secret key is locked — enter your password to unlock') {
    super(message)
    this.name = 'IdentityLockedError'
  }
}

/** Device-wrapped key present but not yet decrypted, or storage still initializing. */
export class IdentityPendingError extends Error {
  constructor(message = 'Secret key is still encrypted — wait for storage to finish loading') {
    super(message)
    this.name = 'IdentityPendingError'
  }
}

/** Stored skHex is unreadable/corrupt; refuse to overwrite with a new random identity. */
export class IdentityCorruptError extends Error {
  constructor(
    message = 'Stored secret key is unreadable. Import an nsec backup to recover — Brezn will not overwrite it.',
  ) {
    super(message)
    this.name = 'IdentityCorruptError'
  }
}

// State cache for fast synchronous access
let stateCache: StoredStateV1 | null = null

/** Password-wrapped ciphertext waiting for unlock (module-level; survives before client exists). */
let pendingPasswordWrappedSk: string | null = null
/** Active password session after unlock (derived wrap key in RAM only). */
let passwordSession: PasswordSession | null = null
let identityVaultLocked = false
const identityVaultLockListeners = new Set<() => void>()

/** Fires after a password vault locks (idle timeout or explicit lock). */
export function onIdentityVaultLocked(listener: () => void): () => void {
  identityVaultLockListeners.add(listener)
  return () => {
    identityVaultLockListeners.delete(listener)
  }
}

function notifyIdentityVaultLocked(): void {
  for (const listener of identityVaultLockListeners) listener()
}

export function isIdentityVaultLocked(): boolean {
  return identityVaultLocked
}

export function setIdentityVaultLocked(locked: boolean): void {
  identityVaultLocked = locked
}

export function getPasswordSession(): PasswordSession | null {
  return passwordSession
}

export function setPasswordSession(session: PasswordSession | null): void {
  passwordSession = session
}

export function getPendingPasswordWrappedSk(): string | null {
  return pendingPasswordWrappedSk
}

export function setPendingPasswordWrappedSk(wrapped: string | null): void {
  pendingPasswordWrappedSk = wrapped
}

/**
 * Drop plaintext from memory and require the password again.
 * No-op unless password protection is on and a wrapped blob is still available.
 * Does not rewrite the blob at rest.
 */
export function lockIdentityVault(): boolean {
  if (getStoredSkProtection() !== SK_PROTECTION_PASSWORD) return false
  const wrapped = pendingPasswordWrappedSk
  if (!wrapped || !isPasswordWrappedSk(wrapped)) return false
  if (!passwordSession && identityVaultLocked) return false
  passwordSession = null
  identityVaultLocked = true
  if (stateCache) {
    stateCache = {
      ...stateCache,
      skHex: wrapped,
      skProtection: SK_PROTECTION_PASSWORD,
    }
  }
  notifyIdentityVaultLocked()
  return true
}

export function getStoredSkProtection(): SkProtection {
  const s = stateCache ?? readLocalAppState()
  if (
    s.skProtection === SK_PROTECTION_PASSWORD ||
    isPasswordWrappedSk(s.skHex) ||
    pendingPasswordWrappedSk
  ) {
    return SK_PROTECTION_PASSWORD
  }
  return SK_PROTECTION_DEVICE
}

/**
 * Unlock a password-protected identity before or after the client is created.
 * Updates `stateCache` with plaintext `skHex` for the session.
 */
export async function unlockIdentityVault(password: string): Promise<void> {
  return runVaultExclusive(async () => {
    const wrapped =
      pendingPasswordWrappedSk ??
      (stateCache?.skHex && isPasswordWrappedSk(stateCache.skHex) ? stateCache.skHex : null)

    if (!wrapped) throw new Error('No password-protected key to unlock')

    const session = await openPasswordSession(wrapped, password)
    passwordSession = session
    pendingPasswordWrappedSk = await rewrapSkWithSession(session)
    identityVaultLocked = false

    const pubkey = getPublicKey(hexToBytes(session.skHex))
    const npub = nip19.npubEncode(pubkey)
    const prev = stateCache ?? { mutedTerms: [], blockedPubkeys: [] }
    stateCache = {
      ...prev,
      skHex: session.skHex,
      skProtection: SK_PROTECTION_PASSWORD,
      pubkey: prev.pubkey ?? pubkey,
      npub: prev.npub ?? npub,
    }
  })
}

/** Lock flags only. Callers persist session state themselves — this result is not stored. */
function noteVaultLockFromLoadedState(loaded: StoredStateV1): void {
  const sk = loaded.skHex
  if (typeof sk === 'string' && isPasswordWrappedSk(sk)) {
    pendingPasswordWrappedSk = sk
    identityVaultLocked = true
    return
  }
  // Protection flag without the blob yet (localStorage mirror). Stay locked until IndexedDB settles.
  if (
    loaded.skProtection === SK_PROTECTION_PASSWORD &&
    !passwordSession &&
    !identityStorageInitFinished
  ) {
    identityVaultLocked = true
    return
  }
  if (passwordSession && isLegacyPlainSkHex(sk)) {
    identityVaultLocked = false
  }
}

function sessionStateFromLoaded(loaded: StoredStateV1): StoredStateV1 {
  const sk = loaded.skHex
  const markLocked =
    isPasswordWrappedSk(sk) ||
    (loaded.skProtection === SK_PROTECTION_PASSWORD &&
      !passwordSession &&
      !identityStorageInitFinished)
  noteVaultLockFromLoadedState(loaded)
  if (markLocked && loaded.skProtection !== SK_PROTECTION_PASSWORD) {
    return { ...loaded, skProtection: SK_PROTECTION_PASSWORD }
  }
  return loaded
}

function payloadHasSecret(next: StoredStateV1 | null | undefined): boolean {
  if (!next?.skHex) return pendingPasswordWrappedSk != null
  return (
    isLegacyPlainSkHex(next.skHex) ||
    isPasswordWrappedSk(next.skHex) ||
    isDeviceWrappedSk(next.skHex) ||
    pendingPasswordWrappedSk != null
  )
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** IndexedDB wins for the secret. In-memory edits win only when they differ from the LS snapshot. */
function mergeIdentityState(
  base: StoredStateV1,
  ls: StoredStateV1,
  memory: StoredStateV1 | null,
): StoredStateV1 {
  const memoryPlain = Boolean(memory?.skHex && isLegacyPlainSkHex(memory.skHex))
  const skHex =
    (memoryPlain ? memory?.skHex : undefined) ??
    (typeof base.skHex === 'string' && base.skHex ? base.skHex : undefined) ??
    (typeof memory?.skHex === 'string' && memory.skHex ? memory.skHex : undefined)

  const pick = <T>(
    memoryVal: T | undefined,
    lsVal: T | undefined,
    baseVal: T | undefined,
  ): T | undefined => {
    if (memory && memoryVal !== undefined && !sameJson(memoryVal, lsVal)) return memoryVal
    return baseVal ?? memoryVal ?? lsVal
  }

  return {
    mutedTerms: pick(memory?.mutedTerms, ls.mutedTerms, base.mutedTerms) ?? [],
    blockedPubkeys: pick(memory?.blockedPubkeys, ls.blockedPubkeys, base.blockedPubkeys) ?? [],
    followedPubkeys: pick(memory?.followedPubkeys, ls.followedPubkeys, base.followedPubkeys),
    settings: pick(memory?.settings, ls.settings, base.settings),
    pubkey: memoryPlain
      ? (memory?.pubkey ?? base.pubkey ?? ls.pubkey)
      : (base.pubkey ?? memory?.pubkey ?? ls.pubkey),
    npub: memoryPlain
      ? (memory?.npub ?? base.npub ?? ls.npub)
      : (base.npub ?? memory?.npub ?? ls.npub),
    skProtection: memoryPlain
      ? (memory?.skProtection ?? base.skProtection ?? ls.skProtection)
      : (base.skProtection ?? memory?.skProtection ?? ls.skProtection),
    skHex,
  }
}

/** True after IndexedDB (or a definitive read failure) has finished. */
let identityStorageInitFinished = false
/** A secret was seen in LS or IndexedDB. Keyless writes must not replace it. */
let secretWasPresent = false
let identityInitPromise: Promise<void> | null = null

export function isIdentityStorageReady(): boolean {
  return identityStorageInitFinished
}

/** Pubkey, password flag, or any skHex — IndexedDB may still hold the only secret. */
export function identityMaterialMayExistOnDisk(): boolean {
  const s = stateCache ?? readLocalAppState()
  if (s.pubkey || s.npub) return true
  if (s.skProtection === SK_PROTECTION_PASSWORD) return true
  if (typeof s.skHex === 'string' && s.skHex.length > 0) return true
  return pendingPasswordWrappedSk != null
}

export function initializeStateCache(): Promise<void> {
  if (!identityInitPromise) {
    identityInitPromise = runInitializeStateCache().catch((err) => {
      console.warn('Identity storage init failed:', err)
      identityStorageInitFinished = true
    })
  }
  return identityInitPromise
}

/** Settings mirror only. A secret stored the old way in localStorage is discarded. */
function readLocalAppState(): StoredStateV1 {
  const loaded = loadJsonSync<StoredStateV1>(LS_KEY, { mutedTerms: [], blockedPubkeys: [] })
  if (typeof loaded.skHex !== 'string' || !loaded.skHex) return loaded
  scrubSkHexFromLocalStorageMirror()
  const rest = { ...loaded }
  delete rest.skHex
  return rest
}

async function runInitializeStateCache(): Promise<void> {
  const ls = readLocalAppState()

  let idbReadable = false
  let fromIdb: StoredStateV1 | null = null

  if (isBreznStorageConsentGranted()) {
    const rec = await readIndexedDbValue<StoredStateV1>(LS_KEY)
    if (rec.ok) {
      idbReadable = true
      if (rec.value && typeof rec.value === 'object' && !Array.isArray(rec.value)) {
        const storedSk = rec.value.skHex
        if (typeof storedSk === 'string' && storedSk.length > 0 && !isLegacyPlainSkHex(storedSk)) {
          secretWasPresent = true
        }
        fromIdb = await loadEncryptedJson<StoredStateV1>(
          LS_KEY,
          { mutedTerms: [], blockedPubkeys: [] },
          ['skHex'],
        )
      }
    }
  }

  // Read memory after the await so edits made while IndexedDB was in flight are kept.
  const memoryAtMerge = stateCache
  const merged = mergeIdentityState(fromIdb ?? ls, ls, memoryAtMerge)
  if (payloadHasSecret(merged)) secretWasPresent = true
  stateCache = sessionStateFromLoaded(merged)

  if (isBreznStorageConsentGranted() && idbReadable) {
    noteSkHexDurableInIndexedDb()
  }

  if (
    stateCache &&
    stateCache.skProtection === SK_PROTECTION_PASSWORD &&
    !pendingPasswordWrappedSk &&
    !isPasswordWrappedSk(stateCache.skHex)
  ) {
    identityVaultLocked = false
  }

  identityStorageInitFinished = true

  if (memoryAtMerge !== null && isBreznStorageConsentGranted() && stateCache) {
    try {
      await enqueuePersistEncrypted()
    } catch (err) {
      console.warn('Failed to flush identity state after storage init:', err)
    }
  }
}

/**
 * Timeout path: fill settings from the mirror so the UI can paint.
 * IndexedDB init is still allowed to finish and win. Cleartext secrets in the mirror are not loaded.
 */
function fallbackStateFromLocalStorage(): void {
  if (stateCache !== null) return
  stateCache = sessionStateFromLoaded(readLocalAppState())
}

if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
  syncBreznIndexedDbWriteConsentFromStorage()
}

/**
 * Resolves when IndexedDB identity init has settled (no timeout).
 * Callers that must not mint or drop a key wait on this.
 */
export const whenIdentityStorageSettled: Promise<void> =
  typeof window !== 'undefined' ? initializeStateCache().then(() => {}) : Promise.resolve()

/**
 * Resolves when identity/storage init finished, or after a timeout so the shell can paint.
 * The timeout does not scrub secrets and does not mark storage ready.
 */
export const whenIdentityReady: Promise<void> =
  typeof window !== 'undefined'
    ? Promise.race([
        whenIdentityStorageSettled,
        new Promise<void>((resolve) => {
          setTimeout(() => {
            fallbackStateFromLocalStorage()
            resolve()
          }, IDENTITY_INIT_TIMEOUT_MS)
        }),
      ])
    : Promise.resolve()

export function loadState(): StoredStateV1 {
  if (stateCache !== null) {
    return stateCache
  }
  const loaded = readLocalAppState()
  stateCache = sessionStateFromLoaded(loaded)

  if (loaded.skHex && (isDeviceWrappedSk(loaded.skHex) || isPasswordWrappedSk(loaded.skHex))) {
    initializeStateCache().catch(() => {
      // Ignore errors
    })
  }

  return stateCache
}

function canPersistState(): boolean {
  return typeof localStorage !== 'undefined'
}

/** Serializes durable writes; each job persists the latest `stateCache` (not a stale snapshot). */
let persistChain: Promise<void> = Promise.resolve()
let persistDirty = false

async function persistStateEncrypted(): Promise<boolean> {
  const next = stateCache
  if (!next) return true
  if (secretWasPresent && !payloadHasSecret(next)) {
    throw new Error('Refusing to overwrite a stored secret key with keyless state')
  }

  const forDisk: StoredStateV1 = { ...next }

  if (next.skProtection === SK_PROTECTION_PASSWORD || passwordSession || pendingPasswordWrappedSk) {
    forDisk.skProtection = SK_PROTECTION_PASSWORD
    const plainSk = next.skHex
    if (passwordSession && plainSk && isLegacyPlainSkHex(plainSk)) {
      const sessionForWrap = { ...passwordSession, skHex: plainSk }
      passwordSession = sessionForWrap
      const wrapped = await rewrapSkWithSession(sessionForWrap)
      if (passwordSession !== sessionForWrap || stateCache !== next) {
        persistDirty = true
        return true
      }
      pendingPasswordWrappedSk = wrapped
      forDisk.skHex = wrapped
    } else if (pendingPasswordWrappedSk) {
      forDisk.skHex = pendingPasswordWrappedSk
    } else if (next.skHex && isPasswordWrappedSk(next.skHex)) {
      forDisk.skHex = next.skHex
    } else {
      throw new Error('Cannot persist password-protected key without an active session or blob')
    }
  } else {
    forDisk.skProtection = SK_PROTECTION_DEVICE
  }

  if (stateCache !== next) {
    persistDirty = true
    return true
  }

  const idbOk = await saveEncryptedJson(
    LS_KEY,
    forDisk,
    forDisk.skProtection === SK_PROTECTION_PASSWORD ? [] : ['skHex'],
  )
  if (!idbOk) {
    throw new Error('IndexedDB did not accept identity state')
  }
  if (stateCache !== next) persistDirty = true
  if (payloadHasSecret(forDisk) || payloadHasSecret(next)) {
    secretWasPresent = true
    noteSkHexDurableInIndexedDb()
  }
  return true
}

function enqueuePersistEncrypted(): Promise<void> {
  persistDirty = true
  const job = persistChain.then(async () => {
    while (persistDirty) {
      persistDirty = false
      if (!canPersistState()) continue
      if (!isBreznStorageConsentGranted()) continue
      if (!identityStorageInitFinished) continue
      if (!stateCache) continue
      await persistStateEncrypted()
    }
  })
  persistChain = job.then(
    () => undefined,
    (err) => {
      // Keep the chain alive after a failed write; callers still see `job` reject.
      if (!process.env.VITEST) {
        console.warn('Failed to persist encrypted identity state:', err)
      }
    },
  )
  return job
}

let vaultExclusive: Promise<void> = Promise.resolve()

/** Serialize password-vault mutations so persist cannot observe a half-applied session. */
export function runVaultExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = vaultExclusive.then(fn, fn)
  vaultExclusive = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

export function saveState(patch: Partial<StoredStateV1>) {
  const next = { ...loadState(), ...patch }
  stateCache = next

  if (!canPersistState()) return
  if (!isBreznStorageConsentGranted()) return

  // Mirror settings. The secret key stays in IndexedDB.
  const forLocal: Partial<StoredStateV1> = { ...next }
  delete forLocal.skHex
  saveJsonSync(LS_KEY, forLocal as StoredStateV1)

  // A keyless snapshot during init would replace the IndexedDB secret. Wait until the read finishes.
  if (!identityStorageInitFinished) return

  void enqueuePersistEncrypted().catch(() => {
    /* error already logged on persistChain */
  })
}

/** Like saveState, but awaits durable encrypted persist (for vault lifecycle APIs). */
export async function saveStateDurable(patch: Partial<StoredStateV1>): Promise<void> {
  if (!identityStorageInitFinished) await initializeStateCache()

  const next = { ...loadState(), ...patch }
  stateCache = next

  if (!canPersistState()) return
  if (!isBreznStorageConsentGranted()) return

  const forLocal: Partial<StoredStateV1> = { ...next }
  delete forLocal.skHex
  saveJsonSync(LS_KEY, forLocal as StoredStateV1)

  await enqueuePersistEncrypted()
}
