import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Event, Filter } from './nostrPrimitives'
import { createProfileClient } from './profileClient'

const PUBKEY = 'a'.repeat(64)

function kind0(content: string, createdAt: number): Event {
  return {
    id: 'b'.repeat(64),
    pubkey: PUBKEY,
    created_at: createdAt,
    kind: 0,
    tags: [],
    content,
    sig: 'c'.repeat(128),
  }
}

describe('createProfileClient', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not treat relay close without a profile event as a complete empty fetch', async () => {
    const publish = vi.fn(async () => 'd'.repeat(64))
    const client = createProfileClient({
      ensureIdentity: () => ({ pubkey: PUBKEY }),
      subscribe: (_filter: Filter, opts) => {
        opts.oneose?.()
        opts.onclose?.(['wss://relay.example: connection failed'])
        return () => {}
      },
      publish,
      nowSec: () => 1_700_000_000,
    })

    await expect(client.updateProfile({ name: 'Ada' })).rejects.toThrow(/timed out/)
    expect(publish).not.toHaveBeenCalled()
  })

  it('keeps extra kind-0 fields after a successful EOSE fetch', async () => {
    const publish = vi.fn(async (event: Pick<Event, 'kind' | 'content' | 'tags'>) => {
      expect(JSON.parse(event.content)).toEqual({
        name: 'Ada',
        nip05: 'ada@example.com',
      })
      return 'd'.repeat(64)
    })
    const client = createProfileClient({
      ensureIdentity: () => ({ pubkey: PUBKEY }),
      subscribe: (_filter: Filter, opts) => {
        opts.onevent(kind0(JSON.stringify({ name: 'Old', nip05: 'ada@example.com' }), 10))
        opts.oneose?.()
        return () => {}
      },
      publish,
      nowSec: () => 1_700_000_000,
    })

    await expect(client.updateProfile({ name: 'Ada' })).resolves.toBe('d'.repeat(64))
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('returns display_name from the own kind-0', async () => {
    const client = createProfileClient({
      ensureIdentity: () => ({ pubkey: PUBKEY }),
      subscribe: (_filter: Filter, opts) => {
        opts.onevent(kind0(JSON.stringify({ name: 'alice', display_name: 'Alice Liddell' }), 10))
        opts.oneose?.()
        return () => {}
      },
      publish: vi.fn(async () => 'd'.repeat(64)),
      nowSec: () => 1_700_000_000,
    })

    await expect(client.getMyProfile()).resolves.toEqual({
      name: 'alice',
      displayName: 'Alice Liddell',
      picture: undefined,
      about: undefined,
    })
  })

  it('writes display_name when the settings name is saved', async () => {
    const publish = vi.fn(async (event: Pick<Event, 'kind' | 'content' | 'tags'>) => {
      expect(JSON.parse(event.content)).toEqual({
        name: 'Bob',
        display_name: 'Bob',
        nip05: 'ada@example.com',
      })
      return 'd'.repeat(64)
    })
    const client = createProfileClient({
      ensureIdentity: () => ({ pubkey: PUBKEY }),
      subscribe: (_filter: Filter, opts) => {
        opts.onevent(
          kind0(
            JSON.stringify({
              name: 'alice',
              display_name: 'Alice',
              nip05: 'ada@example.com',
            }),
            10,
          ),
        )
        opts.oneose?.()
        return () => {}
      },
      publish,
      nowSec: () => 1_700_000_000,
    })

    await expect(client.updateProfile({ name: 'Bob', displayName: 'Bob' })).resolves.toBe(
      'd'.repeat(64),
    )
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('does not write after a timeout that only saw a partial kind-0', async () => {
    vi.useFakeTimers()
    const publish = vi.fn(async () => 'd'.repeat(64))
    const client = createProfileClient({
      ensureIdentity: () => ({ pubkey: PUBKEY }),
      subscribe: (_filter: Filter, opts) => {
        opts.onevent(kind0(JSON.stringify({ name: 'Old', nip05: 'ada@example.com' }), 10))
        return () => {}
      },
      publish,
      nowSec: () => 1_700_000_000,
    })

    const pending = expect(client.updateProfile({ name: 'Ada' })).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(20_000)
    await pending
    expect(publish).not.toHaveBeenCalled()
  })
})
