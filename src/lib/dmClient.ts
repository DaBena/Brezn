import { hexToBytes } from '@noble/hashes/utils'
import { nip04, type Event, type Filter } from './nostrPrimitives'
import {
  NIP17_KINDS,
  dmPeerFromRumor,
  rumorToLogicalEvent,
  unwrapGiftWrap,
  verifyEvent,
  wrapDirectMessage,
} from './nip17'
import { NOSTR_KINDS } from './breznNostr'
import type { RelayTransport } from './relayTransport'
import {
  DM_PEER_MODERATION_TEXT_MAX,
  GET_DM_PARTIAL_PER_RELAY_TIMEOUT_MS,
  GET_DM_HISTORY_TIMEOUT_MS,
} from './constants'

export type Conversation = {
  /** Other user's public key (64 hex chars) */
  pubkey: string
  /** Unix timestamp of last message (either direction) */
  lastMessageAt: number
  /** Preview of last message (first 50 chars, or '[encrypted]' if decryption failed) */
  lastMessagePreview: string
  /** Preview of the peer's most recent DM (same slice rules); empty if none decrypted inbound yet */
  lastPeerPreview: string
  /** Longer slice of that peer DM for keyword matching (see `DM_PEER_MODERATION_TEXT_MAX`) */
  lastPeerTextForModeration: string
  /** Unix timestamp of peer's most recent DM used for `lastPeerPreview` */
  lastPeerMessageAt: number
  /** Unix timestamp of viewer's most recent outbound DM to this peer */
  lastViewerMessageAt: number
}

export type GetConversationsOptions = {
  /** Fires after each relay finishes (EOSE/timeout/close) so the UI can show partial results immediately. */
  onProgress?: (conversations: Conversation[]) => void
  signal?: AbortSignal
}

export type DecryptedDM = {
  /** Original encrypted event */
  event: Event
  /** Decrypted plaintext content */
  decryptedContent: string
  /** Whether the message was sent by the current user */
  isFromMe: boolean
  /** NIP-04 kind 4: ciphertext is not authenticated. */
  legacy?: boolean
}

export type GetDMsWithOptions = {
  /** Fires after each relay finishes so the thread can render before slower relays complete. */
  onProgress?: (messages: DecryptedDM[]) => void
  signal?: AbortSignal
}

type SubscribeFn = (
  filter: Filter,
  opts: {
    onevent: (evt: Event) => void
    oneose?: () => void
    onclose?: (reasons: string[]) => void
    immediate?: boolean
  },
) => () => void

export type DmClientDeps = {
  ensureIdentity: () => { skHex: string; pubkey: string }
  whenIdentityReady: Promise<void>
  subscribe: SubscribeFn
  publish: (event: Pick<Event, 'kind' | 'content' | 'tags'>) => Promise<string>
  publishSigned: (event: Event, relayUrls?: readonly string[]) => Promise<string>
  getRelays: () => string[]
  transport: RelayTransport
  parseRelayUrlOrThrow: (input: string) => string
}

/** Lowercase hex pubkey from the first `p` tag (NIP-04 DM recipient). */
function dmRecipientPubkeyLower(evt: Event): string | null {
  const p = evt.tags.find((t) => t[0] === 'p' && typeof t[1] === 'string')?.[1]
  return p && /^[0-9a-fA-F]{64}$/.test(p) ? p.toLowerCase() : null
}

function closeSubSafely(closer: (() => void) | null): void {
  if (!closer) return
  try {
    closer()
  } catch {
    /* already stopped */
  }
}

type ParsedDm = {
  logicalEvent: Event
  decryptedContent: string
  isFromMe: boolean
  otherPubkey: string
  legacy: boolean
}

/** NIP-17 send; NIP-17 and legacy NIP-04 receive. History stays per-relay. */
export function createDmClient(deps: DmClientDeps) {
  const parsedByWrapId = new Map<string, ParsedDm | null>()
  const PARSED_DM_CACHE_MAX = 2000
  let dmSubSeq = 0

  function rememberParsed(cacheKey: string, value: ParsedDm | null): void {
    if (parsedByWrapId.size >= PARSED_DM_CACHE_MAX) {
      const oldest = parsedByWrapId.keys().next().value
      if (oldest) parsedByWrapId.delete(oldest)
    }
    parsedByWrapId.set(cacheKey, value)
  }

  function parseDmEvent(event: Event, identity?: { skHex: string; pubkey: string }): ParsedDm {
    const { skHex, pubkey } = identity ?? deps.ensureIdentity()
    const me = pubkey.toLowerCase()
    const cacheKey = `${me}:${event.id}`
    if (parsedByWrapId.has(cacheKey)) {
      const cached = parsedByWrapId.get(cacheKey)
      if (!cached) throw new Error('DM event could not be decrypted')
      return cached
    }

    try {
      return parseDmEventUncached(event, skHex, me, cacheKey)
    } catch (err) {
      rememberParsed(cacheKey, null)
      throw err
    }
  }

  function parseDmEventUncached(
    event: Event,
    skHex: string,
    me: string,
    cacheKey: string,
  ): ParsedDm {
    if (event.kind === NOSTR_KINDS.giftWrap) {
      const rumor = unwrapGiftWrap(event, hexToBytes(skHex))
      if (rumor.kind !== NIP17_KINDS.chat && rumor.kind !== NIP17_KINDS.fileMessage) {
        throw new Error(`unsupported NIP-17 rumor kind ${rumor.kind}`)
      }
      const otherPubkey = dmPeerFromRumor(rumor, me)
      if (!otherPubkey) {
        throw new Error('Could not determine DM peer from rumor')
      }
      const parsed: ParsedDm = {
        logicalEvent: rumorToLogicalEvent(rumor),
        decryptedContent: rumor.content,
        isFromMe: rumor.pubkey.toLowerCase() === me,
        otherPubkey,
        legacy: false,
      }
      rememberParsed(cacheKey, parsed)
      return parsed
    }

    if (event.kind === NOSTR_KINDS.encryptedDm) {
      if (!verifyEvent(event)) {
        throw new Error('DM event signature is invalid')
      }
      const senderPubkey = event.pubkey
      const isFromMe = senderPubkey.toLowerCase() === me
      let decryptedContent: string
      if (isFromMe) {
        const recipientPubkey = dmRecipientPubkeyLower(event)
        if (!recipientPubkey) {
          throw new Error('Recipient pubkey not found in tags')
        }
        decryptedContent = nip04.decrypt(hexToBytes(skHex), recipientPubkey, event.content)
        const parsed: ParsedDm = {
          logicalEvent: event,
          decryptedContent,
          isFromMe: true,
          otherPubkey: recipientPubkey,
          legacy: true,
        }
        rememberParsed(cacheKey, parsed)
        return parsed
      }
      decryptedContent = nip04.decrypt(hexToBytes(skHex), senderPubkey.toLowerCase(), event.content)
      const parsed: ParsedDm = {
        logicalEvent: event,
        decryptedContent,
        isFromMe: false,
        otherPubkey: senderPubkey.toLowerCase(),
        legacy: true,
      }
      rememberParsed(cacheKey, parsed)
      return parsed
    }

    rememberParsed(cacheKey, null)
    throw new Error(`unsupported DM event kind ${event.kind}`)
  }

  async function publishDmRelaysList(): Promise<void> {
    const relays = deps.getRelays()
    if (relays.length === 0) return
    try {
      await deps.publish({
        kind: NOSTR_KINDS.dmRelays,
        content: '',
        tags: relays.map((url) => ['relay', url]),
      })
    } catch {
      // Non-fatal: DMs still work via configured relays.
    }
  }

  async function resolveDmPublishRelays(recipientPubkey: string): Promise<string[]> {
    const fallback = deps.getRelays()
    const peer = recipientPubkey.trim().toLowerCase()
    if (fallback.length === 0) return []

    return await new Promise((resolve) => {
      let settled = false
      let best: Event | null = null
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(tid)
        unsub()
        const urls: string[] = []
        const seen = new Set<string>()
        for (const t of best?.tags ?? []) {
          if (t[0] !== 'relay' || typeof t[1] !== 'string') continue
          let norm: string
          try {
            const u = new URL(deps.parseRelayUrlOrThrow(t[1]))
            u.username = ''
            u.password = ''
            u.hash = ''
            u.search = ''
            norm = u.toString().replace(/\/+$/, '')
          } catch {
            continue
          }
          const key = norm.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          urls.push(norm)
        }
        resolve(urls.length > 0 ? urls : fallback)
      }
      const tid = setTimeout(finish, 2500)
      let unsub = () => {}
      unsub = deps.subscribe(
        { kinds: [NOSTR_KINDS.dmRelays], authors: [peer], limit: 20 },
        {
          immediate: true,
          onevent: (evt) => {
            if (!best || evt.created_at >= best.created_at) best = evt
          },
          oneose: finish,
          onclose: finish,
        },
      )
      if (settled) unsub()
    })
  }

  async function sendDM(recipientPubkey: string, content: string): Promise<string> {
    await deps.whenIdentityReady
    const { skHex } = deps.ensureIdentity()
    const peerHex = recipientPubkey.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(peerHex)) {
      throw new Error('Invalid recipient pubkey')
    }
    const plaintext = content
    if (!plaintext.trim()) {
      throw new Error('Message is empty')
    }

    void publishDmRelaysList()

    const { rumor, wraps } = wrapDirectMessage(hexToBytes(skHex), peerHex, plaintext)
    const recipientRelays = await resolveDmPublishRelays(peerHex)
    const ourRelays = deps.getRelays()

    const results = await Promise.allSettled(
      wraps.map((wrap) => {
        const p = dmRecipientPubkeyLower(wrap)
        const urls = p === peerHex ? recipientRelays : ourRelays
        return deps.publishSigned(wrap, urls.length > 0 ? urls : ourRelays)
      }),
    )
    if (!results.some((r) => r.status === 'fulfilled')) {
      const firstErr = results.find((r) => r.status === 'rejected') as
        PromiseRejectedResult | undefined
      throw firstErr?.reason instanceof Error
        ? firstErr.reason
        : new Error('Failed to publish NIP-17 gift wraps')
    }
    return rumor.id
  }

  function decryptDM(event: Event): string {
    try {
      return parseDmEvent(event).decryptedContent
    } catch (e) {
      throw new Error(`Failed to decrypt DM: ${e instanceof Error ? e.message : 'Unknown error'}`, {
        cause: e,
      })
    }
  }

  function interpretDM(event: Event): (DecryptedDM & { otherPubkey: string }) | null {
    try {
      const parsed = parseDmEvent(event)
      return {
        event: parsed.logicalEvent,
        decryptedContent: parsed.decryptedContent,
        isFromMe: parsed.isFromMe,
        otherPubkey: parsed.otherPubkey,
        legacy: parsed.legacy,
      }
    } catch {
      return null
    }
  }

  /**
   * Per-relay DM history: filters on one relay only so a slow relay does not block the others.
   */
  function subscribeDmOnSingleRelay(
    relayUrl: string,
    filters: Filter[],
    onevent: (evt: Event) => void,
    label: string,
    timeoutMs: number = GET_DM_HISTORY_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve) => {
      let resolved = false
      let closer: (() => void) | null = null

      const finishRelay = () => {
        if (resolved) return
        resolved = true
        clearTimeout(tid)
        signal?.removeEventListener('abort', finishRelay)
        if (closer) closeSubSafely(closer)
        resolve()
      }

      const tid = setTimeout(finishRelay, timeoutMs)

      if (signal?.aborted) {
        finishRelay()
        return
      }
      signal?.addEventListener('abort', finishRelay)

      if (filters.length === 0) {
        finishRelay()
        return
      }

      closer = deps.transport.subscribe({
        filters,
        closeOnEose: true,
        relayUrls: [relayUrl],
        subId: `${label}-${++dmSubSeq}`,
        onEvent: onevent,
        onEose: finishRelay,
        onClose: finishRelay,
      })
      if (resolved) closeSubSafely(closer)
    })
  }

  async function getConversations(options?: GetConversationsOptions): Promise<Conversation[]> {
    await deps.whenIdentityReady
    const identity = deps.ensureIdentity()
    const me = identity.pubkey.trim().toLowerCase()
    const signal = options?.signal

    const relays = deps.getRelays()
    if (relays.length === 0) {
      return Promise.reject(new Error('No relays configured'))
    }

    const conversations = new Map<string, Conversation>()
    const since = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 90 // last 90 days
    const filters: Filter[] = [
      { kinds: [NOSTR_KINDS.giftWrap], '#p': [me], since, limit: 200 },
      { kinds: [NOSTR_KINDS.encryptedDm], '#p': [me], since, limit: 100 },
      { kinds: [NOSTR_KINDS.encryptedDm], authors: [me], since, limit: 100 },
    ]

    function mergeConversation(
      otherPubkey: string,
      createdAt: number,
      preview: string,
      decryptedForModeration: string,
      fromPeer: boolean,
    ) {
      const existing = conversations.get(otherPubkey)

      let lastMessageAt = existing?.lastMessageAt ?? 0
      let lastMessagePreview = existing?.lastMessagePreview ?? ''
      let lastPeerPreview = existing?.lastPeerPreview ?? ''
      let lastPeerTextForModeration = existing?.lastPeerTextForModeration ?? ''
      let lastPeerMessageAt = existing?.lastPeerMessageAt ?? 0
      let lastViewerMessageAt = existing?.lastViewerMessageAt ?? 0

      if (createdAt >= lastMessageAt) {
        lastMessageAt = createdAt
        lastMessagePreview = preview
      }

      if (fromPeer) {
        if (createdAt >= lastPeerMessageAt) {
          lastPeerMessageAt = createdAt
          lastPeerPreview = preview
          lastPeerTextForModeration = decryptedForModeration
            ? decryptedForModeration.slice(0, DM_PEER_MODERATION_TEXT_MAX)
            : ''
        }
      } else if (createdAt >= lastViewerMessageAt) {
        lastViewerMessageAt = createdAt
      }

      conversations.set(otherPubkey, {
        pubkey: otherPubkey,
        lastMessageAt,
        lastMessagePreview,
        lastPeerPreview,
        lastPeerTextForModeration,
        lastPeerMessageAt,
        lastViewerMessageAt,
      })
    }

    const snapshot = (): Conversation[] =>
      Array.from(conversations.values()).sort((a, b) => b.lastMessageAt - a.lastMessageAt)

    const onProgress = options?.onProgress

    await Promise.all(
      relays.map((relayUrl, idx) =>
        subscribeDmOnSingleRelay(
          relayUrl,
          filters,
          (evt) => {
            if (signal?.aborted) return
            try {
              const parsed = parseDmEvent(evt, identity)
              const preview = parsed.decryptedContent.slice(0, 50)
              mergeConversation(
                parsed.otherPubkey,
                parsed.logicalEvent.created_at,
                preview,
                parsed.isFromMe ? '' : parsed.decryptedContent,
                !parsed.isFromMe,
              )
            } catch {
              // ignore single-event errors
            }
          },
          `brezn-conversations-${idx}`,
          GET_DM_PARTIAL_PER_RELAY_TIMEOUT_MS,
          signal,
        ).then(() => {
          if (!signal?.aborted) onProgress?.(snapshot())
        }),
      ),
    )

    return snapshot()
  }

  async function getDMsWith(
    otherPubkey: string,
    options?: GetDMsWithOptions,
  ): Promise<DecryptedDM[]> {
    await deps.whenIdentityReady
    const identity = deps.ensureIdentity()
    const me = identity.pubkey.trim().toLowerCase()
    const peer = otherPubkey.trim().toLowerCase()
    const signal = options?.signal

    const since = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 90 // last 90 days
    const filters: Filter[] = [
      { kinds: [NOSTR_KINDS.giftWrap], '#p': [me], since, limit: 500 },
      { kinds: [NOSTR_KINDS.encryptedDm], authors: [me], '#p': [peer], since, limit: 500 },
      { kinds: [NOSTR_KINDS.encryptedDm], authors: [peer], '#p': [me], since, limit: 200 },
    ]

    const relays = deps.getRelays()
    if (relays.length === 0) {
      return Promise.reject(new Error('No relays configured'))
    }

    const messages: DecryptedDM[] = []

    const snapshot = (): DecryptedDM[] => {
      const byId = new Map<string, DecryptedDM>()
      for (const m of messages) {
        if (!byId.has(m.event.id)) byId.set(m.event.id, m)
      }
      return [...byId.values()].sort((a, b) => a.event.created_at - b.event.created_at)
    }

    const onProgress = options?.onProgress

    await Promise.all(
      relays.map((relayUrl, idx) =>
        subscribeDmOnSingleRelay(
          relayUrl,
          filters,
          (evt) => {
            if (signal?.aborted) return
            try {
              const parsed = parseDmEvent(evt, identity)
              if (parsed.otherPubkey !== peer) return
              messages.push({
                event: parsed.logicalEvent,
                decryptedContent: parsed.decryptedContent,
                isFromMe: parsed.isFromMe,
                legacy: parsed.legacy,
              })
            } catch {
              // Skip undecryptable events
            }
          },
          `brezn-dm-history-${idx}`,
          GET_DM_PARTIAL_PER_RELAY_TIMEOUT_MS,
          signal,
        ).then(() => {
          if (!signal?.aborted) onProgress?.(snapshot())
        }),
      ),
    )

    return snapshot()
  }

  return { sendDM, decryptDM, interpretDM, getConversations, getDMsWith }
}
