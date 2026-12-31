import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Event } from '../lib/nostrPrimitives'
import { grantDiskPersistenceAndFlushState, type BreznNostrClient } from '../lib/nostrClient'
import {
  decodeGeohashCenter,
  encodeGeohash,
  GEOHASH_LEN_MAX_UI,
  getBrowserLocation,
} from '../lib/geo'
import { contentLooksLikeUnspacedBlob, contentMatchesMutedTerms } from '../lib/moderation'
import { getSavedGeo5, setSavedGeo5 } from '../lib/lastLocation'
import { deletePost } from '../lib/postService'
import {
  RESEND_DELETION_COOLDOWN_MS,
  FEED_INITIAL_MIN_POSTS,
  FEED_AUTO_BACKFILL_MAX_ATTEMPTS,
  FEED_QUERY_LIMIT,
  FEED_SUBSCRIPTION_BATCH_MAX_MS,
  FEED_IN_MEMORY_MAX,
} from '../lib/constants'
import { capFeedEvents, countNewlyMergedFeedEvents, mergeFeedIncoming } from '../lib/feedBatchMerge'
import {
  buildFeedGeoFilters,
  buildFollowedAuthorsFilters,
  filterFeedEventsByQuery,
  getQueryCellsForFeed,
} from '../lib/feedGeoMatch'
import { computeNextUntilCursor } from '../lib/loadMoreCursor'
import { NOSTR_KINDS, ROOT_FEED_EVENT_KINDS } from '../lib/breznNostr'
import {
  isNip52CalendarKind,
  isValidNip52CalendarEvent,
  nip52CalendarMatchesQueryCells,
  nip52SearchBlob,
} from '../lib/nip52'
import { isReplyNote } from '../lib/nostrUtils'
import { i18n } from '../i18n/i18n'
import { runOnEoseUnlessClosed } from '../lib/relayEose'

/** Kind-1 root, or a calendar event in this geo/follow window. Null drops the event. */
function feedIncomingKind(
  evt: Event,
  followed: ReadonlySet<string>,
  calendarCells: readonly string[],
): 'note' | 'calendar' | null {
  if (evt.kind === NOSTR_KINDS.note) {
    if (isReplyNote(evt)) return null
    if (contentLooksLikeUnspacedBlob(evt.content ?? '')) return null
    return 'note'
  }
  if (!isNip52CalendarKind(evt.kind)) return null
  if (!isValidNip52CalendarEvent(evt)) return null
  const fromFollow = followed.has(evt.pubkey.toLowerCase())
  if (!fromFollow && !nip52CalendarMatchesQueryCells(evt, calendarCells)) return null
  return 'calendar'
}

export type LoadMorePageResult = {
  added: number
  /** More older roots may exist (or we can advance `until` after an empty duplicate page). */
  canLoadOlder: boolean
}

export type FeedState =
  | { kind: 'need-location'; locationError?: string }
  | { kind: 'loading' }
  | { kind: 'live' }
  | { kind: 'error'; message: string; code?: 'no-relays' }

export function useLocalFeed(params: {
  client: BreznNostrClient
  mutedTerms: string[]
  blockedPubkeys: string[]
  followedPubkeys: string[]
  deletedNoteIds: Set<string>
  identityPubkey: string | null
}) {
  const { client, mutedTerms, blockedPubkeys, followedPubkeys, deletedNoteIds, identityPubkey } =
    params

  const deletedNoteIdsRef = useRef(deletedNoteIds)
  deletedNoteIdsRef.current = deletedNoteIds
  const lastResendTimeByNoteIdRef = useRef<Record<string, number>>({})

  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  )

  const initialSavedGeo5 = getSavedGeo5()
  const initialGeohashLength = client.getGeohashLength()
  // geohashLength 0 → keep full geo5 for distance/UI; REQ uses global 1-char `#g` plus home cell tags.
  // Else slice geo5 to the precision selector. The REQ then adds that cell's eight neighbors.
  const initialQueryGeohash =
    !isOffline && initialSavedGeo5 && initialGeohashLength !== 0
      ? initialSavedGeo5.slice(0, initialGeohashLength)
      : initialSavedGeo5

  const [geohashLength, setGeohashLength] = useState<number>(initialGeohashLength)
  const [feedState, setFeedState] = useState<FeedState>(() =>
    initialQueryGeohash ? { kind: 'loading' } : { kind: 'need-location' },
  )
  const [events, setEvents] = useState<Event[]>([])
  const [queryGeohash, setQueryGeohash] = useState<string | null>(() =>
    isOffline ? null : initialQueryGeohash,
  )
  const [initialTimedOut, setInitialTimedOut] = useState(false)
  const [lastCloseReasons, setLastCloseReasons] = useState<string[] | null>(null)
  const [isLoadingMore, setIsLoadingMore] = useState(false)

  const geoCell = queryGeohash
  const [viewerGeo5, setViewerGeo5] = useState<string | null>(() => getSavedGeo5())
  const viewerPoint = useMemo(() => {
    return viewerGeo5 ? decodeGeohashCenter(viewerGeo5) : null
  }, [viewerGeo5])

  const unsubRef = useRef<null | (() => void)>(null)
  const eventsRef = useRef(events)
  eventsRef.current = events
  const feedCapRef = useRef(FEED_IN_MEMORY_MAX)
  /** Next `until` when the relay returns only duplicates / empty page. */
  const loadMoreCursorRef = useRef<number | null>(null)
  const loadMoreQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const feedEpochRef = useRef(0)
  const loadMoreCancelRef = useRef<(() => void) | null>(null)
  const locationReqRef = useRef(0)
  const autoBackfillRef = useRef<{ key: string; attempts: number }>({ key: '', attempts: 0 })
  const viewerGeo5Ref = useRef<string | null>(viewerGeo5)
  viewerGeo5Ref.current = viewerGeo5
  const identityPubkeyRef = useRef<string | null>(identityPubkey)
  identityPubkeyRef.current = identityPubkey

  const blockedSet = useMemo(() => new Set(blockedPubkeys), [blockedPubkeys])
  const followedSet = useMemo(
    () => new Set(followedPubkeys.map((p) => p.toLowerCase())),
    [followedPubkeys],
  )
  const followedKey = [...followedSet].sort().join(',')
  const followedSetRef = useRef(followedSet)
  followedSetRef.current = followedSet
  const sortedEvents = useMemo(() => {
    const filtered = events.filter((e) => {
      if (blockedSet.has(e.pubkey)) return false
      if (e.kind === NOSTR_KINDS.note && contentLooksLikeUnspacedBlob(e.content ?? '')) return false
      if (!mutedTerms.length) return true
      if (isNip52CalendarKind(e.kind)) {
        return !contentMatchesMutedTerms(nip52SearchBlob(e), mutedTerms)
      }
      return !contentMatchesMutedTerms(e.content ?? '', mutedTerms)
    })
    return filtered.sort((a, b) => b.created_at - a.created_at)
  }, [events, mutedTerms, blockedSet])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onOnline = () => setIsOffline(false)
    const onOffline = () => setIsOffline(true)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  // navigator.onLine can be wrong on first paint; brief delay avoids a false-offline shell.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const t = window.setTimeout(() => {
      if (navigator.onLine) setIsOffline(false)
    }, 200)
    return () => window.clearTimeout(t)
  }, [])

  const relaysRef = useRef<string[]>([])
  useEffect(() => {
    const currentRelays = client.getRelays()
    const prevRelays = relaysRef.current
    const relaysChanged =
      JSON.stringify([...currentRelays].sort()) !== JSON.stringify([...prevRelays].sort())
    if (relaysChanged && prevRelays.length > 0) {
      eventsRef.current = []
      feedCapRef.current = FEED_IN_MEMORY_MAX
      setEvents([])
      loadMoreCursorRef.current = null
      setFeedState({ kind: 'loading' })
      setInitialTimedOut(false)
      setLastCloseReasons(null)
    }
    relaysRef.current = currentRelays
  }, [client])

  function setLocalQueryFromGeo5(geo5: string, len: number) {
    eventsRef.current = []
    feedCapRef.current = FEED_IN_MEMORY_MAX
    setEvents([])
    loadMoreCursorRef.current = null
    if (len === 0) {
      setQueryGeohash(geo5)
    } else {
      const clampedLen = Math.max(1, Math.min(5, Math.round(len))) as 1 | 2 | 3 | 4 | 5
      setQueryGeohash(geo5.slice(0, clampedLen))
    }
    setFeedState({ kind: 'loading' })
  }

  function applyGeo5AsLocation(geo5: string, opts?: { persistGeo?: boolean }): void {
    if (opts?.persistGeo !== false) {
      setSavedGeo5(geo5)
    }
    setViewerGeo5(geo5)
    if (geo5 === viewerGeo5Ref.current) return
    setFeedState({ kind: 'loading' })
    setInitialTimedOut(false)
    setLastCloseReasons(null)
    setLocalQueryFromGeo5(geo5, geohashLength)
  }

  async function requestLocationAndLoad(opts?: {
    forceBrowser?: boolean
    onFinished?: () => void
  }) {
    try {
      if (!opts?.forceBrowser) {
        const savedGeo5 = getSavedGeo5()
        if (savedGeo5) {
          applyGeo5AsLocation(savedGeo5)
          opts?.onFinished?.()
          return
        }
      }

      const savedBeforeRequest = getSavedGeo5()
      if (!savedBeforeRequest) {
        setFeedState({ kind: 'need-location' })
      }
      const req = ++locationReqRef.current
      const pos = await getBrowserLocation()
      if (req !== locationReqRef.current) return
      const geo5 = encodeGeohash(pos, GEOHASH_LEN_MAX_UI)
      applyGeo5AsLocation(geo5)
      grantDiskPersistenceAndFlushState(client)
    } catch (e) {
      // Prefer last saved cell so we do not trap the user on need-location after a GPS failure.
      const savedGeo5 = getSavedGeo5()
      if (savedGeo5) {
        applyGeo5AsLocation(savedGeo5)
        return
      }
      const msg = e instanceof Error ? e.message : 'Location error'
      setFeedState({ kind: 'need-location', locationError: msg })
    } finally {
      opts?.onFinished?.()
    }
  }

  function setLocationFromGeohash(
    geo5: string,
    opts?: { grantStorageConsent?: boolean; persistGeo?: boolean },
  ): void {
    locationReqRef.current += 1
    applyGeo5AsLocation(geo5, { persistGeo: opts?.persistGeo })
    if (opts?.grantStorageConsent) {
      grantDiskPersistenceAndFlushState(client)
    }
  }

  // New roots use hierarchical `#g`; older notes may match only the exact query prefix.
  const currentRelays = client.getRelays()
  const relaysKey = [...currentRelays].sort().join(',')
  useEffect(() => {
    if (isOffline) return
    if (!queryGeohash) return
    if (currentRelays.length === 0) {
      setFeedState({
        kind: 'error',
        code: 'no-relays',
        message: i18n.t('feed.noRelays'),
      })
      return
    }
    unsubRef.current?.()
    feedEpochRef.current += 1
    loadMoreCancelRef.current?.()
    loadMoreCancelRef.current = null

    eventsRef.current = []
    feedCapRef.current = FEED_IN_MEMORY_MAX
    setEvents([])
    loadMoreCursorRef.current = null
    setFeedState({ kind: 'loading' })
    setInitialTimedOut(false)
    setLastCloseReasons(null)

    let didEose = false
    let eventCount = 0
    let cancelled = false
    const timerIds: number[] = []

    const queryCellsForCalendar = getQueryCellsForFeed(queryGeohash, geohashLength)

    const feedKinds = [...ROOT_FEED_EVENT_KINDS]

    const pendingBatch: Event[] = []
    let rafFlushId: number | null = null
    let maxWaitFlushId: number | null = null

    const flushPending = () => {
      if (rafFlushId != null) {
        cancelAnimationFrame(rafFlushId)
        rafFlushId = null
      }
      if (maxWaitFlushId != null) {
        window.clearTimeout(maxWaitFlushId)
        maxWaitFlushId = null
      }
      if (cancelled || pendingBatch.length === 0) return

      const batch = pendingBatch.splice(0, pendingBatch.length)

      let counted = 0
      for (const evt of batch) {
        if (evt.kind === NOSTR_KINDS.note && !isReplyNote(evt)) counted++
        else if (isNip52CalendarKind(evt.kind)) counted++
      }

      for (const evt of batch) {
        if (evt.kind !== NOSTR_KINDS.note || isReplyNote(evt)) continue
        if (
          identityPubkeyRef.current &&
          evt.pubkey === identityPubkeyRef.current &&
          deletedNoteIdsRef.current.has(evt.id)
        ) {
          const now = Date.now()
          const last = lastResendTimeByNoteIdRef.current[evt.id] ?? 0
          if (now - last >= RESEND_DELETION_COOLDOWN_MS) {
            lastResendTimeByNoteIdRef.current[evt.id] = now
            void deletePost(client, evt, identityPubkeyRef.current).catch(() => {})
          }
        }
      }

      const prevCount = eventCount
      eventCount += counted
      if (prevCount === 0 && counted > 0) setFeedState({ kind: 'live' })

      const next = capFeedEvents(
        filterFeedEventsByQuery(
          mergeFeedIncoming(eventsRef.current, batch),
          queryGeohash,
          geohashLength,
          followedSetRef.current,
        ),
        feedCapRef.current,
      )
      eventsRef.current = next
      setEvents(next)
    }

    const scheduleFlush = () => {
      if (cancelled) return
      if (rafFlushId == null) {
        rafFlushId = requestAnimationFrame(() => {
          rafFlushId = null
          flushPending()
        })
      }
      if (maxWaitFlushId == null) {
        maxWaitFlushId = window.setTimeout(() => {
          maxWaitFlushId = null
          if (rafFlushId != null) {
            cancelAnimationFrame(rafFlushId)
            rafFlushId = null
          }
          flushPending()
        }, FEED_SUBSCRIPTION_BATCH_MAX_MS)
      }
    }

    const onEvent = (evt: Event) => {
      if (cancelled) return
      if (!feedIncomingKind(evt, followedSetRef.current, queryCellsForCalendar)) return
      pendingBatch.push(evt)
      scheduleFlush()
    }
    const makeFeedHandlers = () => {
      let closed = false
      return {
        onevent: onEvent,
        oneose: () => {
          runOnEoseUnlessClosed(
            () => cancelled || closed,
            () => {
              didEose = true
              setFeedState({ kind: 'live' })
            },
          )
        },
        onclose: (reasons: string[]) => {
          closed = true
          if (cancelled) return
          setLastCloseReasons(reasons)
          if (!didEose) setInitialTimedOut(true)
        },
      }
    }

    const feedFilterBase = {
      kinds: feedKinds,
      limit: FEED_QUERY_LIMIT,
    }
    const geoFilters = buildFeedGeoFilters(
      viewerGeo5 ?? queryGeohash,
      geohashLength,
      feedFilterBase,
    )
    const followFilters = buildFollowedAuthorsFilters([...followedSetRef.current], feedFilterBase)
    const unsubGeo = client.subscribeGrouped(geoFilters, makeFeedHandlers(), 'feed')
    const unsubFollow =
      followFilters.length > 0
        ? client.subscribeGrouped(followFilters, makeFeedHandlers(), 'feed-follow')
        : () => {}
    unsubRef.current = () => {
      unsubGeo()
      unsubFollow()
    }
    return () => {
      cancelled = true
      if (rafFlushId != null) cancelAnimationFrame(rafFlushId)
      if (maxWaitFlushId != null) window.clearTimeout(maxWaitFlushId)
      pendingBatch.length = 0
      for (const id of timerIds) window.clearTimeout(id)
      unsubRef.current?.()
    }
  }, [
    client,
    queryGeohash,
    viewerGeo5,
    isOffline,
    relaysKey,
    geohashLength,
    currentRelays.length,
    followedKey,
  ])

  const runLoadMorePage = useRef<() => Promise<LoadMorePageResult>>(() =>
    Promise.resolve({ added: 0, canLoadOlder: false }),
  )
  runLoadMorePage.current = () => {
    if (!queryGeohash) {
      return Promise.resolve({ added: 0, canLoadOlder: false })
    }
    const relays = client.getRelays()
    if (relays.length === 0) {
      setFeedState({
        kind: 'error',
        code: 'no-relays',
        message: i18n.t('feed.noRelays'),
      })
      return Promise.resolve({ added: 0, canLoadOlder: false })
    }

    const ev = eventsRef.current
    const oldest = ev.reduce((min, e) => Math.min(min, e.created_at), Number.POSITIVE_INFINITY)
    if (!Number.isFinite(oldest) || oldest <= 0) {
      return Promise.resolve({ added: 0, canLoadOlder: false })
    }

    const defaultUntil = oldest - 1
    const until = loadMoreCursorRef.current ?? defaultUntil

    const cellsForLoadMore = getQueryCellsForFeed(queryGeohash, geohashLength)

    const queryCellsCalendar = cellsForLoadMore
    const kindsLoadMore = [...ROOT_FEED_EVENT_KINDS]

    return new Promise<LoadMorePageResult>((resolve) => {
      const epoch = feedEpochRef.current
      let settled = false
      let timeoutId = 0
      let rafFlushId: number | null = null

      let batchRelayCount = 0
      let batchMinCreated: number | null = null

      const unsubs: (() => void)[] = []
      const pendingBatch: Event[] = []
      let addedCount = 0

      const flushPending = () => {
        if (rafFlushId != null) {
          cancelAnimationFrame(rafFlushId)
          rafFlushId = null
        }
        if (pendingBatch.length === 0) return
        if (epoch !== feedEpochRef.current) {
          pendingBatch.length = 0
          return
        }
        const batch = pendingBatch.splice(0, pendingBatch.length)
        const prev = eventsRef.current
        const next = filterFeedEventsByQuery(
          mergeFeedIncoming(prev, batch),
          queryGeohash,
          geohashLength,
          followedSetRef.current,
        )
        addedCount += countNewlyMergedFeedEvents(prev, next)
        feedCapRef.current = Math.max(feedCapRef.current, next.length)
        eventsRef.current = next
        setEvents(next)
      }

      const finish = () => {
        if (settled) return
        settled = true
        window.clearTimeout(timeoutId)
        flushPending()
        for (const u of unsubs) {
          try {
            u()
          } catch {
            /* ignore */
          }
        }
        if (loadMoreCancelRef.current === cancel) loadMoreCancelRef.current = null
        setIsLoadingMore(false)
        if (epoch !== feedEpochRef.current) {
          resolve({ added: 0, canLoadOlder: false })
          return
        }
        const listAfter = eventsRef.current
        const feedLo = listAfter.length ? Math.min(...listAfter.map((e) => e.created_at)) : oldest
        const feedHi = listAfter.length ? Math.max(...listAfter.map((e) => e.created_at)) : oldest
        loadMoreCursorRef.current =
          addedCount > 0
            ? null
            : computeNextUntilCursor({
                mergedNewCount: addedCount,
                requestUntil: until,
                batchRelayCount,
                batchMinCreated,
                feedOldestCreated: feedLo,
                feedNewestCreated: feedHi,
              })
        const canLoadOlder = addedCount > 0 || loadMoreCursorRef.current !== null
        resolve({ added: addedCount, canLoadOlder })
      }

      const cancel = () => finish()

      setIsLoadingMore(true)
      const relayRootIdsThisBatch = new Set<string>()
      const timeoutMs = 15_000
      let pendingGroups = 0

      const onEventLoadMore = (evt: Event) => {
        if (epoch !== feedEpochRef.current) return
        const incoming = feedIncomingKind(evt, followedSetRef.current, queryCellsCalendar)
        if (!incoming) return
        if (incoming === 'note') {
          if (relayRootIdsThisBatch.has(evt.id)) return
          if (eventsRef.current.some((e) => e.id === evt.id)) return
          relayRootIdsThisBatch.add(evt.id)
        }

        batchRelayCount++
        batchMinCreated =
          batchMinCreated === null ? evt.created_at : Math.min(batchMinCreated, evt.created_at)

        pendingBatch.push(evt)
        if (rafFlushId == null) {
          rafFlushId = requestAnimationFrame(() => {
            rafFlushId = null
            flushPending()
          })
        }
      }

      const makeGroupDone = () => {
        let done = false
        return () => {
          if (done) return
          done = true
          pendingGroups -= 1
          if (pendingGroups <= 0) finish()
        }
      }

      const loadMoreBase = {
        kinds: kindsLoadMore,
        limit: FEED_QUERY_LIMIT,
        until,
      }
      const followLoadMore = buildFollowedAuthorsFilters([...followedSetRef.current], loadMoreBase)
      pendingGroups = followLoadMore.length > 0 ? 2 : 1
      const geoDone = makeGroupDone()
      unsubs.push(
        client.subscribeGrouped(
          buildFeedGeoFilters(viewerGeo5 ?? queryGeohash, geohashLength, loadMoreBase),
          {
            onevent: onEventLoadMore,
            oneose: geoDone,
            onclose: geoDone,
          },
          'feed',
        ),
      )
      if (followLoadMore.length > 0) {
        const followDone = makeGroupDone()
        unsubs.push(
          client.subscribeGrouped(
            followLoadMore,
            {
              onevent: onEventLoadMore,
              oneose: followDone,
              onclose: followDone,
            },
            'feed-follow',
          ),
        )
      }

      loadMoreCancelRef.current = cancel
      timeoutId = window.setTimeout(() => {
        finish()
      }, timeoutMs)
    })
  }

  const loadMorePage = useCallback((): Promise<LoadMorePageResult> => {
    const next = loadMoreQueueRef.current.then(() => runLoadMorePage.current())
    loadMoreQueueRef.current = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }, [])

  function loadMore() {
    void loadMorePage()
  }

  useEffect(() => {
    if (isOffline) return
    if (!queryGeohash) return
    if (!sortedEvents.length) return
    if (sortedEvents.length >= FEED_INITIAL_MIN_POSTS) return
    if (isLoadingMore) return

    const key = queryGeohash
    if (autoBackfillRef.current.key !== key) autoBackfillRef.current = { key, attempts: 0 }
    if (autoBackfillRef.current.attempts >= FEED_AUTO_BACKFILL_MAX_ATTEMPTS) return

    autoBackfillRef.current.attempts++
    loadMore()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stale loadMore OK
  }, [queryGeohash, isLoadingMore, isOffline, sortedEvents.length])

  function applyGeohashLength(nextLength: number) {
    client.setGeohashLength(nextLength)
    setGeohashLength(nextLength)

    const savedGeo5 = getSavedGeo5()
    if (savedGeo5) {
      setLocalQueryFromGeo5(savedGeo5, nextLength)
    }
  }

  return {
    feedState,
    requestLocationAndLoad,
    setLocationFromGeohash,
    geoCell,
    viewerGeo5,
    isOffline,
    sortedEvents,
    viewerPoint,
    geohashLength,
    initialTimedOut,
    lastCloseReasons,
    isLoadingMore,
    loadMore,
    applyGeohashLength,
  }
}
