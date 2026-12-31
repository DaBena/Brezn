import { hexToBytes } from '@noble/hashes/utils'
import { SimplePool } from 'nostr-tools/pool'
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure'
import type { Event, Filter } from './nostrPrimitives'
import type { RelayTransport, RelayTransportSubscribe } from './relayTransport'

const liveConnectionsEnabled = typeof process === 'undefined' || process.env.VITEST !== 'true'
const PUBLISH_MAX_WAIT_MS = 60_000

export type RelayPoolSubscribeCloser = {
  close: (reason?: string) => void | Promise<void>
}

/** Narrow pool surface so tests can inject a fake without opening sockets. */
export type RelayPool = {
  subscribeMap: (
    requests: { url: string; filter: Filter }[],
    params: {
      id?: string
      abort?: AbortSignal
      onevent?: (evt: Event) => void
      oneose?: () => void
      onclose?: (reasons: { url: string; reason: string }[]) => void
    },
  ) => RelayPoolSubscribeCloser
  publish: (relays: string[], event: Event, params?: { maxWait?: number }) => Promise<string>[]
  ensureRelay: (url: string) => Promise<unknown>
  listConnectionStatus: () => Map<string, boolean>
  close?: (relays: string[]) => void
}

export type SimplePoolRelayTransportOptions = {
  pool?: RelayPool
  liveConnectionsEnabled?: boolean
}

function asFilters(filters: Filter | Filter[]): Filter[] {
  return Array.isArray(filters) ? filters : [filters]
}

/**
 * SimplePool reconnect writes `since` onto the filter objects it holds.
 * Each relay gets its own copy so a reconnect cannot rewrite the caller's filters
 * or leak `since` across relays.
 */
function cloneFilter(filter: Filter): Filter {
  const next: Filter = { ...filter }
  if (filter.ids) next.ids = [...filter.ids]
  if (filter.kinds) next.kinds = [...filter.kinds]
  if (filter.authors) next.authors = [...filter.authors]
  for (const key of Object.keys(filter)) {
    if (!key.startsWith('#')) continue
    const values = filter[key as `#${string}`]
    if (values) next[key as `#${string}`] = [...values]
  }
  return next
}

function toBreznEvent(evt: Event): Event {
  return {
    id: evt.id,
    pubkey: evt.pubkey,
    created_at: evt.created_at,
    kind: evt.kind,
    tags: evt.tags,
    content: evt.content,
    sig: evt.sig,
  }
}

function invokeOnevent(handler: (evt: Event) => void, raw: Event): void {
  try {
    handler(toBreznEvent(raw))
  } catch (err) {
    console.warn('Brezn: error in subscription onevent handler:', err)
  }
}

function createDefaultPool(): RelayPool {
  const pool = new SimplePool({ enableReconnect: true })
  pool.maxWaitForConnection = 5000
  return pool as unknown as RelayPool
}

async function publishToRelays(
  pool: RelayPool,
  event: Event,
  relayUrls: string[],
): Promise<string> {
  const plain = toBreznEvent(event)
  if (!verifyEvent(plain)) {
    throw new Error('Refusing to publish an event with an invalid signature.')
  }
  const results = await Promise.allSettled(
    pool.publish(relayUrls, plain, { maxWait: PUBLISH_MAX_WAIT_MS }),
  )
  if (results.some((r) => r.status === 'fulfilled')) return plain.id
  const first = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
  const reason = first?.reason
  if (reason instanceof Error) throw reason
  throw new Error(
    reason == null
      ? 'Publish failed (no error detail from relay stack).'
      : `Publish failed: ${String(reason)}`,
  )
}

/** SimplePool-backed transport. Outbox and NIP-65 auto-connect stay off; relays are explicit. */
export function createSimplePoolRelayTransport(
  initialRelayUrls: readonly string[],
  options: SimplePoolRelayTransportOptions = {},
): RelayTransport {
  const live = options.liveConnectionsEnabled ?? liveConnectionsEnabled
  const pool = options.pool ?? createDefaultPool()
  /** Default SimplePool already verifies in `_onmessage`; injected fakes do not. */
  const verifyIncoming = Boolean(options.pool)
  let pinnedRelayUrls = [...initialRelayUrls]
  /** SimplePool uses `params.id` as the relay REQ id; reused ids overwrite `openSubs`. */
  let transportSubSeq = 0

  return {
    liveConnectionsEnabled: live,

    connect() {
      if (!live) return
      for (const url of pinnedRelayUrls) {
        void pool.ensureRelay(url).catch(() => {
          /* connect is best-effort; subscribe/publish retry per relay */
        })
      }
    },

    pinRelayUrls(urls: string[]) {
      const next = [...urls]
      const removed = pinnedRelayUrls.filter((url) => !next.includes(url))
      pinnedRelayUrls = next
      if (live && removed.length > 0) pool.close?.(removed)
    },

    poolUrls() {
      return [...pinnedRelayUrls]
    },

    connectedRelayCount() {
      try {
        const connected = new Set<string>()
        for (const [url, isConnected] of pool.listConnectionStatus()) {
          if (isConnected) connected.add(url.replace(/\/+$/, '').toLowerCase())
        }
        let n = 0
        for (const url of pinnedRelayUrls) {
          if (connected.has(url.replace(/\/+$/, '').toLowerCase())) n += 1
        }
        return n
      } catch {
        return 0
      }
    },

    subscribe(req: RelayTransportSubscribe) {
      if (!live) return () => {}

      const filters = asFilters(req.filters)
      const requests: { url: string; filter: Filter }[] = []
      for (const url of req.relayUrls) {
        for (const filter of filters) {
          requests.push({ url, filter: cloneFilter(filter) })
        }
      }

      let closed = false
      const abort = new AbortController()
      let closer: RelayPoolSubscribeCloser | null = null
      const poolId = `${req.subId ?? 'brezn'}-${++transportSubSeq}`
      closer = pool.subscribeMap(requests, {
        id: poolId,
        abort: abort.signal,
        onevent: (evt) => {
          if (closed) return
          const plain = toBreznEvent(evt)
          if (verifyIncoming && !verifyEvent(plain)) return
          invokeOnevent(req.onEvent, plain)
        },
        oneose: () => {
          if (closed) return
          try {
            req.onEose?.()
          } catch (err) {
            console.warn('Error in oneose callback:', err)
          }
          if (req.closeOnEose) {
            closed = true
            abort.abort()
            void closer?.close('closed automatically on eose')
          }
        },
        onclose: (reasons) => {
          if (closed) return
          closed = true
          req.onClose?.(
            (reasons ?? []).map((entry) =>
              entry.reason ? `${entry.url}: ${entry.reason}` : entry.url,
            ),
          )
        },
      })
      if (closed) void closer.close()

      return () => {
        if (closed) return
        closed = true
        abort.abort()
        void closer?.close()
      }
    },

    async publishUnsigned(draft, skHex, relayUrls) {
      const event = finalizeEvent(
        {
          kind: draft.kind,
          content: draft.content,
          tags: draft.tags,
          created_at: draft.created_at,
        },
        hexToBytes(skHex),
      )
      if (!live) return event.id
      return publishToRelays(pool, event, relayUrls)
    },

    async publishSigned(event, relayUrls) {
      if (!live) {
        const plain = toBreznEvent(event)
        if (!verifyEvent(plain)) {
          throw new Error('Refusing to publish an event with an invalid signature.')
        }
        return plain.id
      }
      return publishToRelays(pool, event, relayUrls)
    },
  }
}
