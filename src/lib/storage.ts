import Dexie, { type Table } from 'dexie'
import {
  aesGcmDecryptText,
  aesGcmDecryptTextWithCryptoKey,
  aesGcmEncryptText,
  aesGcmEncryptTextWithCryptoKey,
  randomAesKeyBytes,
} from './aesGcm'
import { BREZN_APP_STATE_LS_KEY, STORAGE_WRITE_CONSENT_KEY } from './constants'
import { isDeviceWrappedSk, isLegacyPlainSkHex, isPasswordWrappedSk } from './skVault'

const DB_NAME = 'brezn-storage'
const DB_VERSION = 1
/** Matches legacy `createObjectStore(name)` — primary key is out-of-line (explicit key per put/get). */
const STORE_NAME = 'keyValueStore'

// Encryption key storage key (separate from data)
const ENCRYPTION_KEY_STORAGE_KEY = 'brezn:encryption-key'

let storageConsentGiven = false

class BreznStorageDexie extends Dexie {
  /** Values keyed by string (out-of-line keys); stores arbitrary structured-clone payloads. */
  keyValueStore!: Table<unknown, string>

  constructor() {
    super(DB_NAME)
    this.version(DB_VERSION).stores({
      [STORE_NAME]: '',
    })
  }
}

let storageDbSingleton: BreznStorageDexie | null = null

export function syncBreznIndexedDbWriteConsentFromStorage(): void {
  try {
    storageConsentGiven = localStorage.getItem(STORAGE_WRITE_CONSENT_KEY) === 'true'
  } catch {
    storageConsentGiven = false
  }
  if (!storageConsentGiven) {
    deviceKeyCache = null
    deviceKeyPromise = null
    storageDbSingleton?.close()
    storageDbSingleton = null
  }
}

export function isBreznStorageConsentGranted(): boolean {
  return storageConsentGiven
}

export function grantBreznIndexedDbWrites(): void {
  try {
    localStorage.setItem(STORAGE_WRITE_CONSENT_KEY, 'true')
  } catch {
    /* ignore quota / private mode */
  }
  storageConsentGiven = true
  // Force the next reader to reconcile with IndexedDB. Keep an in-flight loader
  // so a second grant cannot mint a second durable wrap key.
  deviceKeyCache = null
  deviceKeyEpoch += 1
}

function getStorageDb(): BreznStorageDexie {
  if (!storageConsentGiven) {
    throw new Error('Storage consent not yet given')
  }
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB not supported')
  }
  if (!storageDbSingleton) storageDbSingleton = new BreznStorageDexie()
  return storageDbSingleton
}

async function loadFromIndexedDB<T>(key: string): Promise<T | null> {
  try {
    const db = getStorageDb()
    const result = await db.keyValueStore.get(key)
    return result !== undefined ? (result as T) : null
  } catch {
    return null
  }
}

/** `ok: false` means the read failed — distinct from a missing record. */
export async function readIndexedDbValue<T>(
  key: string,
): Promise<{ ok: true; value: T | null } | { ok: false }> {
  try {
    const db = getStorageDb()
    const result = await db.keyValueStore.get(key)
    if (result === undefined || result === null) return { ok: true, value: null }
    return { ok: true, value: result as T }
  } catch {
    return { ok: false }
  }
}

async function saveToIndexedDB(key: string, value: unknown): Promise<boolean> {
  try {
    const db = getStorageDb()
    await db.keyValueStore.put(value, key)
    return true
  } catch {
    return false
  }
}

async function saveToIndexedDBOrThrow(key: string, value: unknown): Promise<void> {
  const db = getStorageDb()
  await db.keyValueStore.put(value, key)
}

/**
 * App-state mirror in localStorage must never carry `skHex` (ciphertext or plain).
 * Secret material lives in IndexedDB only (device wrap / password blob).
 */
function stripSkHexForLocalStorageMirror(key: string, value: unknown): unknown {
  if (key !== BREZN_APP_STATE_LS_KEY) return value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const copy = { ...(value as Record<string, unknown>) }
  delete copy.skHex
  return copy
}

/** Remove any `skHex` left in the localStorage app-state mirror. */
export function scrubSkHexFromLocalStorageMirror(key: string = BREZN_APP_STATE_LS_KEY): void {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || !('skHex' in parsed)) return
    delete parsed.skHex
    localStorage.setItem(key, JSON.stringify(parsed))
  } catch {
    /* ignore */
  }
}

/** IndexedDB holds the secret, or there was no secret to keep. Drop any mirror copy. */
export function noteSkHexDurableInIndexedDb(): void {
  scrubSkHexFromLocalStorageMirror()
}

function writeLocalStorageMirror(key: string, value: unknown): void {
  try {
    const out = stripSkHexForLocalStorageMirror(key, value)
    localStorage.setItem(key, JSON.stringify(out))
  } catch {
    // ignore storage quota / private mode issues
  }
}

// Hybrid storage: IndexedDB (primary) + localStorage (fallback + sync)
export async function loadJson<T>(key: string, fallback: T): Promise<T> {
  // Try IndexedDB first (more robust)
  try {
    const indexed = await loadFromIndexedDB<T>(key)
    if (indexed !== null) {
      // Sync settings mirror to localStorage — never reintroduce skHex
      writeLocalStorageMirror(key, indexed)
      return indexed
    }
  } catch {
    // IndexedDB failed or consent off, try localStorage
  }

  // Fallback to localStorage
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as T
    // Never promote a secret from the localStorage mirror into IndexedDB.
    const durable = stripSkHexForLocalStorageMirror(key, parsed) as T
    if (storageConsentGiven) {
      try {
        await saveToIndexedDB(key, durable)
      } catch {
        // ignore IndexedDB sync errors
      }
    }
    writeLocalStorageMirror(key, durable)
    return durable
  } catch {
    return fallback
  }
}

export async function saveJson(key: string, value: unknown): Promise<void> {
  if (storageConsentGiven) {
    try {
      // IndexedDB keeps full value including encrypted skHex
      await saveToIndexedDB(key, value)
    } catch {
      // IndexedDB failed, continue with localStorage mirror
    }
  }

  writeLocalStorageMirror(key, value)
}

export function loadJsonSync<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function saveJsonSync(key: string, value: unknown): void {
  writeLocalStorageMirror(key, value)
}

// Device-bound AES-GCM wrapping. The wrap key is a non-extractable CryptoKey in IndexedDB.
// Never falls back to plaintext. Without IndexedDB or Web Crypto the key stays in memory only.
type DeviceKey = { kind: 'crypto'; key: CryptoKey } | { kind: 'raw'; bytes: Uint8Array }

let deviceKeyCache: DeviceKey | null = null
/** In-flight init so parallel callers share one create/load (avoids split wrap keys). */
let deviceKeyPromise: Promise<DeviceKey> | null = null
let deviceKeyPromiseEpoch = 0
let deviceKeyEpoch = 0

function hasSubtleAes(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined'
}

function isAesGcmCryptoKey(value: unknown): value is CryptoKey {
  if (!value || typeof value !== 'object') return false
  // IndexedDB can hand a CryptoKey back from another realm, so instanceof is not enough.
  const sameRealm = typeof CryptoKey !== 'undefined' && value instanceof CryptoKey
  const crossRealm = Object.prototype.toString.call(value) === '[object CryptoKey]'
  if (!sameRealm && !crossRealm) return false
  const key = value as CryptoKey
  const algorithm = key.algorithm
  const name =
    algorithm && typeof algorithm === 'object' && 'name' in algorithm ? algorithm.name : ''
  return key.type === 'secret' && name === 'AES-GCM'
}

function coerceAesKeyBytes(stored: unknown): Uint8Array | null {
  // IndexedDB can hand back binary from another realm, so instanceof is not enough.
  if (ArrayBuffer.isView(stored) && stored.byteLength === 32) {
    return new Uint8Array(stored.buffer, stored.byteOffset, stored.byteLength)
  }
  if (Object.prototype.toString.call(stored) === '[object ArrayBuffer]') {
    const buf = stored as ArrayBuffer
    if (buf.byteLength !== 32) return null
    return new Uint8Array(buf)
  }
  return null
}

function rememberRawDeviceKey(): DeviceKey {
  const key: DeviceKey = { kind: 'raw', bytes: randomAesKeyBytes() }
  deviceKeyCache = key
  return key
}

async function importNonExtractableAesKey(bytes: Uint8Array): Promise<CryptoKey> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return crypto.subtle.importKey('raw', copy, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

async function adoptStoredDeviceKey(value: unknown): Promise<DeviceKey | null> {
  if (isAesGcmCryptoKey(value)) {
    const key: DeviceKey = { kind: 'crypto', key: value }
    deviceKeyCache = key
    return key
  }
  const existing = coerceAesKeyBytes(value)
  if (!existing) return null
  if (!hasSubtleAes()) {
    const key: DeviceKey = { kind: 'raw', bytes: existing }
    deviceKeyCache = key
    return key
  }
  const cryptoKey = await importNonExtractableAesKey(existing)
  await saveToIndexedDBOrThrow(ENCRYPTION_KEY_STORAGE_KEY, cryptoKey)
  const key: DeviceKey = { kind: 'crypto', key: cryptoKey }
  deviceKeyCache = key
  return key
}

async function loadOrCreateDeviceKeyUnlocked(): Promise<DeviceKey> {
  if (deviceKeyCache) {
    if (!(
      storageConsentGiven &&
      deviceKeyCache.kind === 'raw' &&
      typeof indexedDB !== 'undefined'
    )) {
      return deviceKeyCache
    }
    deviceKeyCache = null
  }

  // No IndexedDB: session key in memory only. Never written to disk.
  if (typeof indexedDB === 'undefined' || !storageConsentGiven) {
    return rememberRawDeviceKey()
  }

  const rec = await readIndexedDbValue<unknown>(ENCRYPTION_KEY_STORAGE_KEY)
  if (!storageConsentGiven) {
    return rememberRawDeviceKey()
  }
  if (!rec.ok) {
    throw new Error('Encryption key storage is unavailable')
  }

  // Web Crypto missing: use a legacy raw key if one is already stored. Do not write a new raw key.
  if (!hasSubtleAes()) {
    if (rec.value == null) return rememberRawDeviceKey()
    const adopted = await adoptStoredDeviceKey(rec.value)
    if (!adopted) throw new Error('Stored encryption key is unreadable')
    return adopted
  }

  if (rec.value != null) {
    const adopted = await adoptStoredDeviceKey(rec.value)
    if (!adopted) throw new Error('Stored encryption key is unreadable')
    return adopted
  }

  const cryptoKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  await saveToIndexedDBOrThrow(ENCRYPTION_KEY_STORAGE_KEY, cryptoKey)
  const stored = await readIndexedDbValue<unknown>(ENCRYPTION_KEY_STORAGE_KEY)
  if (stored.ok && stored.value != null) {
    const adopted = await adoptStoredDeviceKey(stored.value)
    if (adopted) return adopted
  }
  const key: DeviceKey = { kind: 'crypto', key: cryptoKey }
  deviceKeyCache = key
  return key
}

async function getOrCreateDeviceKey(): Promise<DeviceKey> {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (deviceKeyPromise && deviceKeyPromiseEpoch !== deviceKeyEpoch) {
      try {
        await deviceKeyPromise
      } catch {
        /* stale loader; retry below */
      }
      deviceKeyPromise = null
      deviceKeyCache = null
    }
    if (deviceKeyCache) {
      const ramOnlyNeedsDurable =
        storageConsentGiven &&
        deviceKeyCache.kind === 'raw' &&
        typeof indexedDB !== 'undefined' &&
        hasSubtleAes()
      if (!ramOnlyNeedsDurable) return deviceKeyCache
      deviceKeyCache = null
      deviceKeyPromise = null
    }
    if (!deviceKeyPromise) {
      deviceKeyPromiseEpoch = deviceKeyEpoch
      deviceKeyPromise = loadOrCreateDeviceKeyUnlocked().catch((err) => {
        deviceKeyPromise = null
        throw err
      })
    }
    const startedEpoch = deviceKeyPromiseEpoch
    const key = await deviceKeyPromise
    if (startedEpoch !== deviceKeyEpoch) {
      deviceKeyCache = null
      deviceKeyPromise = null
      continue
    }
    const ramOnlyNeedsDurable =
      storageConsentGiven &&
      key.kind === 'raw' &&
      typeof indexedDB !== 'undefined' &&
      hasSubtleAes()
    if (!ramOnlyNeedsDurable) return key
    deviceKeyCache = null
    deviceKeyPromise = null
  }
  throw new Error('Device key init did not settle')
}

async function encryptText(plaintext: string): Promise<string> {
  const key = await getOrCreateDeviceKey()
  if (key.kind === 'crypto') return aesGcmEncryptTextWithCryptoKey(key.key, plaintext)
  return aesGcmEncryptText(key.bytes, plaintext)
}

/**
 * Decrypt a device-wrapped field.
 * Password-wrapped blobs are left untouched (caller handles unlock).
 * Cleartext 64-hex secrets are not a stored encoding.
 */
async function decryptText(ciphertext: string): Promise<string> {
  if (isPasswordWrappedSk(ciphertext)) return ciphertext
  if (!isDeviceWrappedSk(ciphertext)) {
    throw new Error('Unrecognized secret key encoding')
  }
  const key = await getOrCreateDeviceKey()
  if (key.kind === 'crypto') return aesGcmDecryptTextWithCryptoKey(key.key, ciphertext)
  return aesGcmDecryptText(key.bytes, ciphertext)
}

// Encrypted storage functions for sensitive data
export async function loadEncryptedJson<T extends Record<string, unknown>>(
  key: string,
  fallback: T,
  encryptedFields: (keyof T)[],
): Promise<T> {
  const data = await loadJson<T>(key, fallback)
  const atRest = { ...data }
  let droppedPlainSecret = false

  for (const field of encryptedFields) {
    const value = data[field]
    if (typeof value === 'string' && value) {
      if (isLegacyPlainSkHex(value)) {
        delete data[field]
        delete atRest[field]
        droppedPlainSecret = true
        continue
      }
      if (isPasswordWrappedSk(value)) continue
      try {
        data[field] = (await decryptText(value)) as T[keyof T]
      } catch (error) {
        const isOperationError = error instanceof DOMException && error.name === 'OperationError'
        if (!isOperationError) {
          console.warn('Decryption failed for field', String(field), error)
        }
        // Keep ciphertext so callers can detect wrapped/locked state — never invent plaintext.
      }
    }
  }

  if (droppedPlainSecret) {
    writeLocalStorageMirror(key, atRest)
    if (storageConsentGiven) {
      try {
        await saveToIndexedDB(key, atRest)
      } catch {
        // In-memory state already has the cleartext field removed.
      }
    }
  }

  return data
}

/** @returns whether IndexedDB accepted the write. localStorage mirror is still updated. */
export async function saveEncryptedJson<T extends Record<string, unknown>>(
  key: string,
  value: T,
  encryptedFields: (keyof T)[],
): Promise<boolean> {
  // Refuse RAM-only wrap keys: ciphertext would survive a reload, the key would not.
  if (!storageConsentGiven) {
    throw new Error('Cannot save encrypted data without storage consent')
  }

  const data = { ...value }

  for (const field of encryptedFields) {
    const fieldValue = data[field]
    if (typeof fieldValue === 'string' && fieldValue) {
      if (isPasswordWrappedSk(fieldValue)) {
        // Already password-wrapped — persist as-is (never device-wrap or plaintext).
        continue
      }
      if (isDeviceWrappedSk(fieldValue)) {
        // Already device-wrapped (e.g. re-save without decrypt) — leave unchanged.
        continue
      }
      // Fail closed: encryption errors propagate; do not write plaintext.
      data[field] = (await encryptText(fieldValue)) as T[keyof T]
    }
  }

  let idbOk = false
  if (storageConsentGiven) {
    idbOk = await saveToIndexedDB(key, data)
  }
  writeLocalStorageMirror(key, data)
  return idbOk
}
