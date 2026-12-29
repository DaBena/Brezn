/**
 * NIP-17 private DMs via NIP-59 gift wrap + NIP-44.
 * Rumors are unsigned kind-14 chat messages; only kind-1059 wraps are published.
 */
import { schnorr } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { generateSecretKey, getPublicKey } from './nostrPrimitives'
import type { Event } from './nostrWireTypes'
import { decryptFromPubkey, encryptToPubkey } from './nip44'
import { NOSTR_KINDS } from './breznNostr'

export const NIP17_KINDS = {
  seal: NOSTR_KINDS.giftSeal,
  chat: NOSTR_KINDS.privateDm,
  /** File-message rumor some clients wrap like a chat message. */
  fileMessage: 15,
  giftWrap: NOSTR_KINDS.giftWrap,
} as const

const TWO_DAYS_SEC = 2 * 24 * 60 * 60
/** Soft cap on decrypted JSON payloads from untrusted wraps. */
const MAX_DECRYPTED_JSON_CHARS = 200_000
const MAX_TAGS = 64
const MAX_TAG_PARTS = 16
const MAX_TAG_PART_CHARS = 1024
const MAX_CONTENT_CHARS = 100_000
const utf8Encoder = new TextEncoder()

export type UnsignedEvent = {
  kind: number
  tags: string[][]
  content: string
  created_at: number
  pubkey: string
}

export type Rumor = UnsignedEvent & { id: string }

function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

function randomPastCreatedAt(): number {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  const unit = buf[0]! / 0x1_0000_0000
  return Math.round(nowSec() - unit * TWO_DAYS_SEC)
}

function isHex32(input: string): boolean {
  if (input.length !== 64) return false
  for (let i = 0; i < 64; i++) {
    const cc = input.charCodeAt(i)
    if (cc < 48 || cc > 102 || (cc > 57 && cc < 97)) return false
  }
  return true
}

function validateEventShape(event: UnsignedEvent): boolean {
  if (!Number.isSafeInteger(event.kind) || event.kind < 0) return false
  if (typeof event.content !== 'string' || event.content.length > MAX_CONTENT_CHARS) return false
  if (!Number.isSafeInteger(event.created_at) || event.created_at < 0) return false
  // Reject millisecond-looking timestamps and far-future clocks (NIP-59 uses recent past).
  if (event.created_at > Math.floor(Date.now() / 1000) + TWO_DAYS_SEC) return false
  if (typeof event.pubkey !== 'string' || !isHex32(event.pubkey)) return false
  if (!Array.isArray(event.tags) || event.tags.length > MAX_TAGS) return false
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag.length === 0 || tag.length > MAX_TAG_PARTS) return false
    for (const part of tag) {
      if (typeof part !== 'string' || part.length > MAX_TAG_PART_CHARS) return false
    }
  }
  return true
}

export function getEventHash(event: UnsignedEvent): string {
  if (!validateEventShape(event)) {
    throw new Error("can't serialize event with wrong or missing properties")
  }
  const serialized = JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
  ])
  return bytesToHex(sha256(utf8Encoder.encode(serialized)))
}

export function finalizeEvent(
  template: Omit<Event, 'id' | 'pubkey' | 'sig'> & { pubkey?: string },
  secretKey: string | Uint8Array,
): Event {
  const sk = typeof secretKey === 'string' ? hexToBytes(secretKey) : secretKey
  const pubkey = bytesToHex(schnorr.getPublicKey(sk))
  const event: UnsignedEvent = {
    kind: template.kind,
    tags: template.tags,
    content: template.content,
    created_at: template.created_at,
    pubkey,
  }
  const id = getEventHash(event)
  const sig = bytesToHex(schnorr.sign(hexToBytes(id), sk))
  return { ...event, id, sig }
}

export function verifyEvent(event: Event): boolean {
  try {
    if (!validateEventShape(event)) return false
    if (typeof event.id !== 'string' || typeof event.sig !== 'string') return false
    const hash = getEventHash(event)
    if (hash !== event.id) return false
    return schnorr.verify(hexToBytes(event.sig), hexToBytes(hash), hexToBytes(event.pubkey))
  } catch {
    return false
  }
}

function encryptJson(data: unknown, privateKey: string | Uint8Array, publicKey: string): string {
  return encryptToPubkey(JSON.stringify(data), privateKey, publicKey)
}

function decryptJson<T>(content: string, privateKey: string | Uint8Array, senderPubkey: string): T {
  const plain = decryptFromPubkey(content, privateKey, senderPubkey)
  if (plain.length > MAX_DECRYPTED_JSON_CHARS) {
    throw new Error('decrypted payload too large')
  }
  return JSON.parse(plain) as T
}

function eventAddressesPubkey(event: { tags: string[][] }, pubkey: string): boolean {
  const want = pubkey.toLowerCase()
  return event.tags.some(
    (t) => t[0] === 'p' && typeof t[1] === 'string' && t[1].toLowerCase() === want,
  )
}

export function createChatRumor(
  senderSecretKey: string | Uint8Array,
  recipientPubkey: string,
  message: string,
  createdAt: number = nowSec(),
): Rumor {
  const sk = typeof senderSecretKey === 'string' ? hexToBytes(senderSecretKey) : senderSecretKey
  const rumor: UnsignedEvent = {
    kind: NIP17_KINDS.chat,
    created_at: createdAt,
    content: message,
    tags: [['p', recipientPubkey.toLowerCase()]],
    pubkey: getPublicKey(sk),
  }
  return { ...rumor, id: getEventHash(rumor) }
}

function createSeal(rumor: Rumor, privateKey: string | Uint8Array, recipientPubkey: string): Event {
  return finalizeEvent(
    {
      kind: NIP17_KINDS.seal,
      content: encryptJson(rumor, privateKey, recipientPubkey),
      created_at: randomPastCreatedAt(),
      tags: [],
    },
    privateKey,
  )
}

function createWrap(seal: Event, recipientPubkey: string): Event {
  const randomKey = generateSecretKey()
  return finalizeEvent(
    {
      kind: NIP17_KINDS.giftWrap,
      content: encryptJson(seal, randomKey, recipientPubkey),
      created_at: randomPastCreatedAt(),
      tags: [['p', recipientPubkey.toLowerCase()]],
    },
    randomKey,
  )
}

/** Build gift wraps for recipient and sender (self-copy), sharing one rumor. */
export function wrapDirectMessage(
  senderSecretKey: string | Uint8Array,
  recipientPubkey: string,
  message: string,
): { rumor: Rumor; wraps: Event[] } {
  const peer = recipientPubkey.trim().toLowerCase()
  const sk = typeof senderSecretKey === 'string' ? hexToBytes(senderSecretKey) : senderSecretKey
  const senderPubkey = getPublicKey(sk)
  const rumor = createChatRumor(sk, peer, message)
  const wraps = [createWrap(createSeal(rumor, sk, peer), peer)]
  if (senderPubkey !== peer) {
    wraps.push(createWrap(createSeal(rumor, sk, senderPubkey), senderPubkey))
  }
  return { rumor, wraps }
}

export function unwrapGiftWrap(wrap: Event, recipientSecretKey: string | Uint8Array): Rumor {
  if (wrap.kind !== NIP17_KINDS.giftWrap) {
    throw new Error(`unexpected wrap kind ${wrap.kind}, expected ${NIP17_KINDS.giftWrap}`)
  }
  if (typeof wrap.pubkey !== 'string' || !isHex32(wrap.pubkey)) {
    throw new Error('gift wrap pubkey is invalid')
  }
  if (typeof wrap.content !== 'string' || !wrap.content) {
    throw new Error('gift wrap content is missing')
  }
  if (!verifyEvent(wrap)) {
    throw new Error('gift wrap signature is invalid')
  }

  const sk =
    typeof recipientSecretKey === 'string' ? hexToBytes(recipientSecretKey) : recipientSecretKey
  const recipientPubkey = getPublicKey(sk)
  // Outer p-tag is advisory in the wild; when present it must address us.
  const wrapPTags = wrap.tags.filter((t) => t[0] === 'p' && typeof t[1] === 'string')
  if (wrapPTags.length > 0 && !eventAddressesPubkey(wrap, recipientPubkey)) {
    throw new Error('gift wrap is not addressed to recipient')
  }

  const seal = decryptJson<Event>(wrap.content, sk, wrap.pubkey)
  if (seal.kind !== NIP17_KINDS.seal) {
    throw new Error(`unexpected seal kind ${seal.kind}, expected ${NIP17_KINDS.seal}`)
  }
  if (!verifyEvent(seal)) {
    throw new Error('seal signature is invalid')
  }
  const rumor = decryptJson<Rumor>(seal.content, sk, seal.pubkey)
  if (rumor.pubkey !== seal.pubkey) {
    throw new Error(`rumor pubkey ${rumor.pubkey} does not match seal pubkey ${seal.pubkey}`)
  }
  if (typeof rumor.id !== 'string' || !rumor.id) {
    throw new Error('rumor missing id')
  }
  const expectedId = getEventHash({
    kind: rumor.kind,
    tags: rumor.tags,
    content: rumor.content,
    created_at: rumor.created_at,
    pubkey: rumor.pubkey,
  })
  if (rumor.id !== expectedId) {
    throw new Error('rumor id does not match its content')
  }
  // Incoming: we must be in p-tags. Self-copy: author is us (peer is in p-tags).
  const rumorAuthor = rumor.pubkey.toLowerCase()
  if (rumorAuthor !== recipientPubkey) {
    if (!eventAddressesPubkey(rumor, recipientPubkey)) {
      throw new Error('rumor is not addressed to recipient')
    }
  }
  return rumor
}

/** Present a rumor as the logical Event used by DM UI (unsigned). */
export function rumorToLogicalEvent(rumor: Rumor): Event {
  return {
    id: rumor.id,
    pubkey: rumor.pubkey,
    created_at: rumor.created_at,
    kind: rumor.kind,
    tags: rumor.tags,
    content: rumor.content,
    sig: '',
  }
}

/** Peer pubkey for a 1:1 kind-14 rumor relative to `me`. */
export function dmPeerFromRumor(rumor: Rumor, me: string): string | null {
  const my = me.toLowerCase()
  const pTags = rumor.tags
    .filter((t) => t[0] === 'p' && typeof t[1] === 'string' && isHex32(t[1].toLowerCase()))
    .map((t) => t[1]!.toLowerCase())
  if (rumor.pubkey.toLowerCase() === my) {
    return pTags.find((p) => p !== my) ?? pTags[0] ?? null
  }
  if (!pTags.includes(my)) return null
  return rumor.pubkey.toLowerCase()
}
