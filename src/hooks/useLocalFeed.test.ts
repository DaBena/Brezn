import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n/i18n'
import { generateGeohashTags } from '../lib/geo'
import { setSavedGeo5 } from '../lib/lastLocation'
import type { BreznNostrClient } from '../lib/nostrClient'
import type { Event, Filter } from '../lib/nostrPrimitives'
import { useLocalFeed } from './useLocalFeed'

const GEO5 = 'u0m1x'
const ME = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)

type GroupedSub = {
  filters: Filter[]
  opts: {
    onevent: (evt: Event) => void
    oneose?: () => void
    onclose?: (reasons: string[]) => void
  }
  label: string
}

function geoTags(geo5 = GEO5): string[][] {
  return generateGeohashTags(geo5).map((g) => ['g', g])
}

function note(partial: Partial<Event> & Pick<Event, 'id'>): Event {
  return {
    pubkey: OTHER,
    kind: 1,
    created_at: 100,
    tags: geoTags(),
    content: 'hello nearby',
    sig: 'c'.repeat(128),
    ...partial,
  }
}

function stubClient(opts?: { relays?: string[] }) {
  const grouped: GroupedSub[] = []
  const publish = vi.fn(async () => 'd'.repeat(64))
  const client = {
    getRelays: () => opts?.relays ?? ['wss://relay.example'],
    getGeohashLength: () => 2,
    setGeohashLength: vi.fn(),
    subscribeGrouped: vi.fn((filters: Filter[], handlers: GroupedSub['opts'], label: string) => {
      grouped.push({ filters, opts: handlers, label })
      queueMicrotask(() => handlers.oneose?.())
      return () => {}
    }),
    publish,
  } as unknown as BreznNostrClient
  return { client, grouped, publish }
}

function emitFeed(grouped: GroupedSub[], evt: Event) {
  for (const sub of grouped) {
    if (sub.label === 'feed') sub.opts.onevent(evt)
  }
}

function renderFeed(
  client: BreznNostrClient,
  overrides?: Partial<Parameters<typeof useLocalFeed>[0]>,
) {
  return renderHook(() =>
    useLocalFeed({
      client,
      mutedTerms: [],
      blockedPubkeys: [],
      followedPubkeys: [],
      deletedNoteIds: new Set(),
      identityPubkey: ME,
      ...overrides,
    }),
  )
}

describe('useLocalFeed', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
  })

  it('stays on need-location and does not subscribe without a saved cell', () => {
    const { client, grouped } = stubClient()
    const { result } = renderFeed(client)
    expect(result.current.feedState).toEqual({ kind: 'need-location' })
    expect(grouped).toHaveLength(0)
  })

  it('shows a local root, drops replies, and hides muted or blocked notes', async () => {
    setSavedGeo5(GEO5)
    const { client, grouped } = stubClient()
    const { result } = renderFeed(client, {
      mutedTerms: ['spamword'],
      blockedPubkeys: ['e'.repeat(64)],
    })

    await waitFor(() => {
      expect(grouped.some((sub) => sub.label === 'feed')).toBe(true)
    })

    const root = note({ id: '1'.repeat(64), content: 'hello nearby' })
    const reply = note({
      id: '2'.repeat(64),
      content: 'a reply',
      tags: [...geoTags(), ['e', root.id]],
    })
    const muted = note({ id: '3'.repeat(64), content: 'contains spamword here' })
    const blocked = note({ id: '4'.repeat(64), pubkey: 'e'.repeat(64), content: 'blocked author' })

    act(() => {
      emitFeed(grouped, root)
      emitFeed(grouped, reply)
      emitFeed(grouped, muted)
      emitFeed(grouped, blocked)
    })

    await waitFor(() => {
      expect(result.current.sortedEvents.map((evt) => evt.id)).toEqual([root.id])
    })
    expect(result.current.feedState).toEqual({ kind: 'live' })
  })

  it('reports no-relays when a cell is saved but the relay list is empty', async () => {
    setSavedGeo5(GEO5)
    const { client, grouped } = stubClient({ relays: [] })
    const { result } = renderFeed(client)

    await waitFor(() => {
      expect(result.current.feedState).toMatchObject({ kind: 'error', code: 'no-relays' })
    })
    expect(grouped).toHaveLength(0)
  })

  it('re-publishes a kind-5 deletion when an own deleted root reappears', async () => {
    setSavedGeo5(GEO5)
    const { client, grouped, publish } = stubClient()
    const deleted = note({ id: '5'.repeat(64), pubkey: ME, content: 'own deleted post' })
    renderFeed(client, { deletedNoteIds: new Set([deleted.id]) })

    await waitFor(() => {
      expect(grouped.some((sub) => sub.label === 'feed')).toBe(true)
    })

    act(() => {
      emitFeed(grouped, deleted)
    })

    await waitFor(() => {
      expect(publish).toHaveBeenCalledWith({
        kind: 5,
        content: '',
        tags: [['e', deleted.id]],
      })
    })
  })
})
