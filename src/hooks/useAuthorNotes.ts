import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Event, Filter } from '../lib/nostrPrimitives'
import type { BreznNostrClient } from '../lib/nostrClient'
import { FEED_QUERY_LIMIT } from '../lib/constants'
import { computeNextUntilCursor } from '../lib/loadMoreCursor'
import { contentLooksLikeUnspacedBlob, contentMatchesMutedTerms } from '../lib/moderation'
import { NOSTR_KINDS, ROOT_FEED_EVENT_KINDS } from '../lib/breznNostr'
import {
  isNip52CalendarKind,
  isValidNip52CalendarEvent,
  nip52ReplaceableMergeKey,
  nip52SearchBlob,
} from '../lib/nip52'

function authorFeedStableKey(e: Event): string {
  return nip52ReplaceableMergeKey(e) ?? `id:${e.id}`
}

function acceptAuthorFeedEvent(
  evt: Event,
  authorPubkey: string,
  blockedPubkeys: readonly string[],
  mutedTerms: string[],
): boolean {
  if (evt.pubkey !== authorPubkey) return false
  if (blockedPubkeys.includes(evt.pubkey)) return false
  if (evt.kind === NOSTR_KINDS.note) {
    if (contentLooksLikeUnspacedBlob(evt.content ?? '')) return false
    if (contentMatchesMutedTerms(evt.content ?? '', mutedTerms)) return false
    return true
  }
  if (isNip52CalendarKind(evt.kind)) {
    if (!isValidNip52CalendarEvent(evt)) return false
    if (contentMatchesMutedTerms(nip52SearchBlob(evt), mutedTerms)) return false
    return true
  }
  return false
}

/** Merge by event id for notes; NIP-52 calendar events dedupe by replaceable `d` (newest wins). */
function mergeAuthorFeedEvents(prev: Event[], incoming: Event[]): Event[] {
  const map = new Map<string, Event>()
  for (const e of prev) map.set(authorFeedStableKey(e), e)
  for (const e of incoming) {
    const k = authorFeedStableKey(e)
    const ex = map.get(k)
    if (ex && nip52ReplaceableMergeKey(e) && e.created_at < ex.created_at) continue
    map.set(k, e)
  }
  return [...map.values()].sort((a, b) => b.created_at - a.created_at)
}

export function useAuthorNotes(params: {
  client: BreznNostrClient
  authorPubkey: string | null
  mutedTerms: string[]
  blockedPubkeys: string[]
  isOffline: boolean
}) {
  const { client, authorPubkey, mutedTerms, blockedPubkeys, isOffline } = params

  const mutedRef = useRef(mutedTerms)
  const blockedRef = useRef(blockedPubkeys)

  const [events, setEvents] = useState<Event[]>([])
  const [hasMore, setHasMore] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [authorScope, setAuthorScope] = useState(authorPubkey)
  if (authorScope !== authorPubkey) {
    setAuthorScope(authorPubkey)
    setEvents([])
    setHasMore(true)
    setLoadingMore(false)
  }
  const seenIdsRef = useRef<Set<string>>(new Set())
  const eventsRef = useRef<Event[]>([])
  const loadMoreCursorRef = useRef<number | null>(null)
  const authorEpochRef = useRef(0)
  const loadMoreStopRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    mutedRef.current = mutedTerms
    blockedRef.current = blockedPubkeys
  }, [mutedTerms, blockedPubkeys])

  useLayoutEffect(() => {
    eventsRef.current = events
  }, [events])

  useEffect(() => {
    if (!authorPubkey) return
    authorEpochRef.current += 1
    loadMoreStopRef.current?.()
    loadMoreStopRef.current = null
    seenIdsRef.current = new Set()
    loadMoreCursorRef.current = null
  }, [authorPubkey])

  useEffect(() => {
    if (isOffline || !authorPubkey) return
    if (blockedPubkeys.includes(authorPubkey)) {
      loadMoreCursorRef.current = null
      return
    }

    const filter: Filter = {
      kinds: [...ROOT_FEED_EVENT_KINDS],
      authors: [authorPubkey],
      limit: FEED_QUERY_LIMIT,
    }

    let cancelled = false
    const pending: Event[] = []
    let rafId: number | null = null
    const flush = () => {
      rafId = null
      if (cancelled || pending.length === 0) return
      const batch = pending.splice(0, pending.length)
      setEvents((prev) => mergeAuthorFeedEvents(prev, batch))
    }
    const unsub = client.subscribe(filter, {
      onevent: (evt) => {
        if (cancelled) return
        if (!acceptAuthorFeedEvent(evt, authorPubkey, blockedRef.current, mutedRef.current)) return
        if (seenIdsRef.current.has(evt.id)) return
        seenIdsRef.current.add(evt.id)
        pending.push(evt)
        if (rafId == null) rafId = requestAnimationFrame(flush)
      },
    })

    return () => {
      cancelled = true
      if (rafId != null) cancelAnimationFrame(rafId)
      pending.length = 0
      unsub()
    }
    // blockedPubkeys read via blockedRef (synced in layout) — do not list array in deps or every
    // parent render re-subscribes and spams relays with concurrent REQs.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- blockedPubkeys via blockedRef only
  }, [client, isOffline, authorPubkey])

  const loadMore = useCallback(() => {
    if (!authorPubkey || isOffline || loadingMore || !hasMore) return
    if (blockedRef.current.includes(authorPubkey)) return

    const current = eventsRef.current
    const oldest = current.length
      ? Math.min(...current.map((e) => e.created_at))
      : Math.floor(Date.now() / 1000)
    const defaultUntil = oldest - 1
    if (!Number.isFinite(defaultUntil) || defaultUntil <= 0) {
      setHasMore(false)
      return
    }
    const until = loadMoreCursorRef.current ?? defaultUntil

    setLoadingMore(true)
    const filter: Filter = {
      kinds: [...ROOT_FEED_EVENT_KINDS],
      authors: [authorPubkey],
      limit: FEED_QUERY_LIMIT,
      until,
    }

    const epoch = authorEpochRef.current
    const batchById = new Map<string, Event>()
    let batchRelayCount = 0
    let batchMinCreated: number | null = null
    let done = false
    const cleanup: { timeoutId: number; unsub: () => void } = { timeoutId: 0, unsub: () => {} }

    const finish = () => {
      if (done) return
      done = true
      window.clearTimeout(cleanup.timeoutId)
      cleanup.unsub()
      if (loadMoreStopRef.current === finish) loadMoreStopRef.current = null
      setLoadingMore(false)
      if (authorEpochRef.current !== epoch) return
      const merged = batchById.size
      for (const evt of batchById.values()) seenIdsRef.current.add(evt.id)
      if (merged) setEvents((prev) => mergeAuthorFeedEvents(prev, [...batchById.values()]))

      const listAfter = eventsRef.current
      const feedLo = listAfter.length ? Math.min(...listAfter.map((e) => e.created_at)) : oldest
      const feedHi = listAfter.length ? Math.max(...listAfter.map((e) => e.created_at)) : oldest
      if (merged > 0) {
        loadMoreCursorRef.current = null
      } else {
        loadMoreCursorRef.current = computeNextUntilCursor({
          mergedNewCount: merged,
          requestUntil: until,
          batchRelayCount,
          batchMinCreated,
          feedOldestCreated: feedLo,
          feedNewestCreated: feedHi,
        })
      }
      setHasMore(merged > 0 || loadMoreCursorRef.current !== null)
    }

    loadMoreStopRef.current = finish
    cleanup.unsub = client.subscribe(filter, {
      onevent: (evt) => {
        if (authorEpochRef.current !== epoch) return
        if (!acceptAuthorFeedEvent(evt, authorPubkey, blockedRef.current, mutedRef.current)) return
        batchRelayCount++
        batchMinCreated =
          batchMinCreated === null ? evt.created_at : Math.min(batchMinCreated, evt.created_at)
        if (seenIdsRef.current.has(evt.id)) return
        const k = authorFeedStableKey(evt)
        const existing = batchById.get(k)
        if (existing && nip52ReplaceableMergeKey(evt) && evt.created_at < existing.created_at)
          return
        batchById.set(k, evt)
      },
      oneose: finish,
      immediate: true,
    })

    cleanup.timeoutId = window.setTimeout(finish, 15_000)
  }, [authorPubkey, client, hasMore, isOffline, loadingMore])

  const blockedAuthor = Boolean(authorPubkey && blockedPubkeys.includes(authorPubkey))
  const sortedEvents = useMemo(() => {
    if (blockedAuthor) return []
    return [...events].sort((a, b) => b.created_at - a.created_at)
  }, [blockedAuthor, events])

  return {
    events: sortedEvents,
    hasMore: blockedAuthor ? false : hasMore,
    loadingMore: blockedAuthor ? false : loadingMore,
    loadMore,
  }
}
