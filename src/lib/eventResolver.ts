import type { Event } from './nostrPrimitives'
import type { BreznNostrClient } from './nostrClient'
import { threadRootEventId } from './nip10Thread'
import { sanitizeRelayHints } from './noteDeepLink'
import { runOnEoseUnlessClosed } from './relayEose'

const CACHE_TTL_MS = 10 * 60 * 1000
const CACHE_MAX = 300
/** Query timeout after relays are ready. Cold start waits separately via `whenRelaysReady`. */
export const EVENT_RESOLVE_TIMEOUT_MS = 8000
const RELAY_READY_WAIT_MS = 8000
/** Some relays cap `ids` length; stay conservative. */
const IDS_CHUNK = 80

type CachedEvent = { value: Event | null; cachedAt: number }

type FetchChunkResult = {
  found: Record<string, Event | null>
  timedOut: boolean
}

const cache = new Map<string, CachedEvent>()
const batchInflight = new Map<string, Promise<Record<string, Event | null>>>()

function normalizeEventId(eventId: string): string {
  return (eventId ?? '').trim().toLowerCase()
}

function readCache(eventId: string): Event | null | undefined {
  const item = cache.get(eventId)
  if (!item) return undefined
  if (Date.now() - item.cachedAt > CACHE_TTL_MS) {
    cache.delete(eventId)
    return undefined
  }
  return item.value
}

function writeCache(eventId: string, value: Event | null): void {
  cache.set(eventId, { value, cachedAt: Date.now() })
  if (cache.size <= CACHE_MAX) return
  const oldest = cache.keys().next().value
  if (oldest) cache.delete(oldest)
}

async function waitForRelays(client: BreznNostrClient): Promise<void> {
  if (typeof client.whenRelaysReady !== 'function') return
  await client.whenRelaysReady(RELAY_READY_WAIT_MS)
}

function fetchIdsChunk(
  client: BreznNostrClient,
  ids: string[],
  relayUrls?: string[],
): Promise<FetchChunkResult> {
  if (ids.length === 0) return Promise.resolve({ found: {}, timedOut: false })
  const idSet = new Set(ids)
  const found: Record<string, Event | null> = {}
  for (const id of ids) found[id] = null

  return new Promise((resolve) => {
    let settled = false
    let unsub = () => {}
    const timer: { id: ReturnType<typeof setTimeout> | null } = { id: null }
    const finish = (timedOut: boolean) => {
      if (settled) return
      settled = true
      if (timer.id !== null) clearTimeout(timer.id)
      unsub()
      resolve({ found, timedOut })
    }
    const onEvent = (evt: Event) => {
      const lo = evt.id.toLowerCase()
      if (!idSet.has(lo)) return
      found[lo] = evt
    }
    const onEose = () => {
      runOnEoseUnlessClosed(
        () => settled,
        () => finish(false),
      )
    }
    const onClose = () => {
      finish(true)
    }
    // Resolve by event id across all kinds (not only kind:1),
    // otherwise quoted nevent references (e.g. kind:20) fall back to external links.
    const filter = { ids, limit: ids.length }
    const closer =
      relayUrls?.length && typeof client.subscribeGrouped === 'function'
        ? client.subscribeGrouped([filter], {
            onevent: onEvent,
            oneose: onEose,
            onclose: onClose,
            relayUrls,
          })
        : client.subscribe(filter, {
            onevent: onEvent,
            oneose: onEose,
            onclose: onClose,
          })
    unsub = closer
    if (settled) closer()
    timer.id = globalThis.setTimeout(() => finish(true), EVENT_RESOLVE_TIMEOUT_MS)
  })
}

async function fetchEventsByIdsUncached(
  client: BreznNostrClient,
  ids: string[],
  relayUrls?: string[],
): Promise<{ found: Record<string, Event | null>; timedOut: boolean }> {
  const merged: Record<string, Event | null> = {}
  let timedOut = false
  for (let i = 0; i < ids.length; i += IDS_CHUNK) {
    const chunk = ids.slice(i, i + IDS_CHUNK)
    const part = await fetchIdsChunk(client, chunk, relayUrls)
    Object.assign(merged, part.found)
    if (part.timedOut) timedOut = true
  }
  return { found: merged, timedOut }
}

function mergeRelayUrls(client: BreznNostrClient, relayHints: string[]): string[] {
  const hints = sanitizeRelayHints(relayHints)
  if (hints.length === 0) return []
  const base = typeof client.getRelays === 'function' ? client.getRelays() : []
  const out: string[] = []
  const seen = new Set<string>()
  for (const url of [...base, ...hints]) {
    const key = url.replace(/\/+$/, '').toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(url)
  }
  return out
}

export async function resolveEventsById(
  client: BreznNostrClient,
  eventIdsInput: string[],
  opts?: { relayHints?: string[] },
): Promise<Record<string, Event | null>> {
  const eventIds = [
    ...new Set(eventIdsInput.map(normalizeEventId).filter((id) => /^[0-9a-f]{64}$/.test(id))),
  ]
  const relayUrls = mergeRelayUrls(client, opts?.relayHints ?? [])
  const retryMisses = relayUrls.length > 0
  const out: Record<string, Event | null> = {}
  const need: string[] = []
  for (const id of eventIds) {
    const c = readCache(id)
    if (c) {
      out[id] = c
      continue
    }
    // A cached miss on the user's relays should not block a later lookup with nevent hints.
    if (c === null && !retryMisses) {
      out[id] = null
      continue
    }
    need.push(id)
  }
  if (need.length === 0) return out

  const batchKey = `${need.slice().sort().join(',')}|${relayUrls.join(',')}`
  let p = batchInflight.get(batchKey)
  if (!p) {
    p = waitForRelays(client)
      .then(() =>
        fetchEventsByIdsUncached(client, need, relayUrls.length > 0 ? relayUrls : undefined),
      )
      .then((fetched) => {
        const res: Record<string, Event | null> = {}
        for (const id of need) {
          const v = fetched.found[id] ?? null
          // Timeout misses stay uncached so a later lookup can retry after relays catch up.
          if (v || !fetched.timedOut) writeCache(id, v)
          res[id] = v
        }
        return res
      })
      .finally(() => {
        batchInflight.delete(batchKey)
      })
    batchInflight.set(batchKey, p)
  }

  const batchResult = await p
  return { ...out, ...batchResult }
}

export async function resolveEventById(
  client: BreznNostrClient,
  eventIdInput: string,
  opts?: { relayHints?: string[] },
): Promise<Event | null> {
  const eventId = normalizeEventId(eventIdInput)
  if (!/^[0-9a-f]{64}$/.test(eventId)) return null
  const r = await resolveEventsById(client, [eventId], opts)
  return r[eventId] ?? null
}

/** Open the NIP-10 root when `evt` is a reply; otherwise return `evt`. */
export async function resolveThreadRoot(
  client: BreznNostrClient,
  evt: Event,
  opts?: { relayHints?: string[] },
): Promise<Event> {
  const rootId = threadRootEventId(evt)
  if (!rootId || rootId.toLowerCase() === evt.id.toLowerCase()) return evt
  const resolved = await resolveEventById(client, rootId, opts)
  return resolved ?? evt
}
