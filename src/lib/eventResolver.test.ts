import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Event } from './nostrPrimitives'
import type { BreznNostrClient } from './nostrClient'
import { EVENT_RESOLVE_TIMEOUT_MS, resolveEventById } from './eventResolver'

function makeEvent(id: string): Event {
  return {
    id,
    pubkey: 'b'.repeat(64),
    created_at: 1,
    kind: 1,
    tags: [],
    content: 'hello',
    sig: 'c'.repeat(128),
  }
}

describe('resolveEventById', () => {
  test('resolves event via subscribe ids filter', async () => {
    const eventId = 'a'.repeat(64)
    const event = makeEvent(eventId)
    const subscribe = vi.fn((filter, opts) => {
      expect(filter.ids).toEqual([eventId])
      opts.onevent(event)
      opts.oneose?.()
      return () => {}
    })
    const client = { subscribe } as unknown as BreznNostrClient
    const result = await resolveEventById(client, eventId)
    expect(result?.id).toBe(eventId)
    expect(subscribe).toHaveBeenCalledTimes(1)
  })

  test('uses cache for repeated lookups', async () => {
    const eventId = 'd'.repeat(64)
    const event = makeEvent(eventId)
    const subscribe = vi.fn((_, opts) => {
      opts.onevent(event)
      opts.oneose?.()
      return () => {}
    })
    const client = { subscribe } as unknown as BreznNostrClient

    const r1 = await resolveEventById(client, eventId)
    const r2 = await resolveEventById(client, eventId)

    expect(r1?.id).toBe(eventId)
    expect(r2?.id).toBe(eventId)
    expect(subscribe).toHaveBeenCalledTimes(1)
  })

  test('retries a cached miss with nevent relay hints', async () => {
    const eventId = 'e'.repeat(64)
    const event = makeEvent(eventId)
    const subscribe = vi.fn((_, opts) => {
      opts.oneose?.()
      return () => {}
    })
    const subscribeGrouped = vi.fn((filters, opts) => {
      expect(filters[0].ids).toEqual([eventId])
      expect(opts.relayUrls).toEqual(['wss://user.relay', 'wss://hint.relay'])
      opts.onevent(event)
      opts.oneose?.()
      return () => {}
    })
    const client = {
      subscribe,
      subscribeGrouped,
      getRelays: () => ['wss://user.relay'],
    } as unknown as BreznNostrClient

    expect(await resolveEventById(client, eventId)).toBeNull()
    const found = await resolveEventById(client, eventId, { relayHints: ['wss://hint.relay'] })
    expect(found?.id).toBe(eventId)
    expect(subscribeGrouped).toHaveBeenCalledTimes(1)
  })

  test('waits for relays before looking up an id', async () => {
    const eventId = 'f'.repeat(64)
    const event = makeEvent(eventId)
    let releaseReady: ((value: boolean) => void) | undefined
    const whenRelaysReady = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          releaseReady = resolve
        }),
    )
    const subscribe = vi.fn((_, opts) => {
      opts.onevent(event)
      opts.oneose?.()
      return () => {}
    })
    const client = { subscribe, whenRelaysReady } as unknown as BreznNostrClient

    const pending = resolveEventById(client, eventId)
    await Promise.resolve()
    expect(subscribe).not.toHaveBeenCalled()
    releaseReady?.(true)
    expect((await pending)?.id).toBe(eventId)
    expect(whenRelaysReady).toHaveBeenCalledTimes(1)
    expect(subscribe).toHaveBeenCalledTimes(1)
  })
})

describe('resolveEventById timeout cache', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test('does not cache a miss after relays close without a successful EOSE', async () => {
    const eventId = '2'.repeat(64)
    const subscribe = vi.fn((_, opts) => {
      opts.oneose?.()
      opts.onclose?.(['wss://relay.example: connection failed'])
      return () => {}
    })
    const client = { subscribe } as unknown as BreznNostrClient

    expect(await resolveEventById(client, eventId)).toBeNull()
    expect(await resolveEventById(client, eventId)).toBeNull()
    expect(subscribe).toHaveBeenCalledTimes(2)
  })

  test('does not cache a timeout miss', async () => {
    vi.useFakeTimers()
    const eventId = '1'.repeat(64)
    const subscribe = vi.fn(() => () => {})
    const client = { subscribe } as unknown as BreznNostrClient

    const first = resolveEventById(client, eventId)
    await vi.advanceTimersByTimeAsync(EVENT_RESOLVE_TIMEOUT_MS)
    expect(await first).toBeNull()

    const second = resolveEventById(client, eventId)
    await vi.advanceTimersByTimeAsync(EVENT_RESOLVE_TIMEOUT_MS)
    expect(await second).toBeNull()
    expect(subscribe).toHaveBeenCalledTimes(2)
  })
})
