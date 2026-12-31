import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { describe, expect, it, vi } from 'vitest'
import type { Event, Filter } from './nostrPrimitives'
import {
  createSimplePoolRelayTransport,
  type RelayPool,
  type RelayPoolSubscribeCloser,
} from './simplePoolRelayTransport'

type FakeMapCall = {
  requests: { url: string; filter: Filter }[]
  params: {
    id?: string
    abort?: AbortSignal
    onevent?: (evt: Event) => void
    oneose?: () => void
    onclose?: (reasons: { url: string; reason: string }[]) => void
  }
  closer: RelayPoolSubscribeCloser & { closed: boolean }
}

function signedEvent(content = 'hello'): Event {
  const sk = generateSecretKey()
  return finalizeEvent({ kind: 1, content, tags: [], created_at: 1_700_000_000 }, sk)
}

function createFakePool() {
  const maps: FakeMapCall[] = []
  const published: { relays: string[]; event: Event }[] = []
  const ensured: string[] = []
  const status = new Map<string, boolean>()

  const pool: RelayPool = {
    subscribeMap(requests, params) {
      const closer = {
        closed: false,
        close() {
          closer.closed = true
        },
      }
      maps.push({ requests, params, closer })
      return closer
    },
    publish(relays, event) {
      published.push({ relays: [...relays], event })
      return relays.map(async () => 'ok')
    },
    async ensureRelay(url) {
      ensured.push(url)
      status.set(url, true)
      return {}
    },
    listConnectionStatus() {
      return status
    },
  }

  return { pool, maps, published, ensured, status }
}

describe('createSimplePoolRelayTransport', () => {
  it('skips sockets when live connections are disabled', async () => {
    const fake = createFakePool()
    const transport = createSimplePoolRelayTransport(['wss://relay.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: false,
    })
    transport.connect()
    const unsub = transport.subscribe({
      filters: { kinds: [1] },
      relayUrls: ['wss://relay.example'],
      onEvent: vi.fn(),
    })
    unsub()
    const event = signedEvent()
    await expect(transport.publishSigned(event, ['wss://relay.example'])).resolves.toBe(event.id)
    expect(fake.ensured).toEqual([])
    expect(fake.maps).toHaveLength(0)
    expect(fake.published).toHaveLength(0)
  })

  it('pins relays, connects them, and reports the connected count', async () => {
    const fake = createFakePool()
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    transport.pinRelayUrls(['wss://b.example', 'wss://c.example'])
    expect(transport.poolUrls()).toEqual(['wss://b.example', 'wss://c.example'])
    transport.connect()
    await vi.waitFor(() => {
      expect(fake.ensured).toEqual(['wss://b.example', 'wss://c.example'])
    })
    expect(transport.connectedRelayCount()).toBe(2)
  })

  it('counts only pinned relays toward connectedRelayCount', async () => {
    const fake = createFakePool()
    fake.status.set('wss://peer-inbox.example', true)
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    transport.connect()
    await vi.waitFor(() => {
      expect(fake.ensured).toEqual(['wss://a.example'])
    })
    expect(transport.connectedRelayCount()).toBe(1)
  })

  it('subscribeMap sends one filter list per relay and drops invalid signatures', () => {
    const fake = createFakePool()
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    const onEvent = vi.fn()
    const unsub = transport.subscribe({
      filters: [
        { kinds: [1], limit: 5 },
        { kinds: [0], authors: ['a'.repeat(64)] },
      ],
      relayUrls: ['wss://a.example', 'wss://b.example'],
      subId: 'brezn-feed-1',
      onEvent,
    })

    expect(fake.maps).toHaveLength(1)
    expect(fake.maps[0]?.params.id).toMatch(/^brezn-feed-1-\d+$/)
    expect(fake.maps[0]?.requests).toEqual([
      { url: 'wss://a.example', filter: { kinds: [1], limit: 5 } },
      { url: 'wss://a.example', filter: { kinds: [0], authors: ['a'.repeat(64)] } },
      { url: 'wss://b.example', filter: { kinds: [1], limit: 5 } },
      { url: 'wss://b.example', filter: { kinds: [0], authors: ['a'.repeat(64)] } },
    ])

    const good = signedEvent('ok')
    fake.maps[0]?.params.onevent?.(good)
    fake.maps[0]?.params.onevent?.({ ...good, sig: '00'.repeat(64) })
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(onEvent.mock.calls[0]?.[0]).toMatchObject({ id: good.id, content: 'ok' })

    unsub()
    expect(fake.maps[0]?.closer.closed).toBe(true)
    fake.maps[0]?.params.onevent?.(signedEvent('late'))
    expect(onEvent).toHaveBeenCalledTimes(1)
  })

  it('clones filters per relay so a reconnect cannot rewrite the caller query', () => {
    const fake = createFakePool()
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    const geo = ['u0', 'u1']
    const filter: Filter = { kinds: [1], '#g': geo, limit: 5 }
    const unsub = transport.subscribe({
      filters: [filter],
      relayUrls: ['wss://a.example', 'wss://b.example'],
      onEvent: vi.fn(),
    })

    const sentA = fake.maps[0]?.requests[0]?.filter
    const sentB = fake.maps[0]?.requests[1]?.filter
    expect(sentA).toEqual(filter)
    expect(sentB).toEqual(filter)
    expect(sentA).not.toBe(filter)
    expect(sentB).not.toBe(filter)
    expect(sentA).not.toBe(sentB)
    expect(sentA?.['#g']).not.toBe(geo)

    if (sentA) sentA.since = 1_700_000_100
    geo.push('u2')
    expect(filter.since).toBeUndefined()
    expect(filter['#g']).toEqual(['u0', 'u1', 'u2'])
    expect(sentB?.since).toBeUndefined()
    expect(sentB?.['#g']).toEqual(['u0', 'u1'])

    unsub()
  })

  it('closeOnEose closes the subscription after the first aggregated EOSE', () => {
    const fake = createFakePool()
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    const onEose = vi.fn()
    transport.subscribe({
      filters: { kinds: [4] },
      relayUrls: ['wss://a.example'],
      closeOnEose: true,
      onEvent: vi.fn(),
      onEose,
    })
    fake.maps[0]?.params.oneose?.()
    expect(onEose).toHaveBeenCalledTimes(1)
    expect(fake.maps[0]?.closer.closed).toBe(true)
    fake.maps[0]?.params.oneose?.()
    expect(onEose).toHaveBeenCalledTimes(1)
  })

  it('closes immediately if EOSE arrives before subscribeMap returns', () => {
    const fake = createFakePool()
    fake.pool.subscribeMap = (requests, params) => {
      const closer = {
        closed: false,
        close() {
          closer.closed = true
        },
      }
      fake.maps.push({ requests, params, closer })
      params.oneose?.()
      return closer
    }
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    const onEose = vi.fn()
    transport.subscribe({
      filters: { kinds: [4] },
      relayUrls: ['wss://a.example'],
      closeOnEose: true,
      onEvent: vi.fn(),
      onEose,
    })
    expect(onEose).toHaveBeenCalledTimes(1)
    expect(fake.maps[0]?.closer.closed).toBe(true)
  })

  it('assigns a unique pool id when callers reuse the same subId', () => {
    const fake = createFakePool()
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    const first = transport.subscribe({
      filters: { kinds: [4] },
      relayUrls: ['wss://a.example'],
      subId: 'brezn-dm-history-0',
      onEvent: vi.fn(),
    })
    const second = transport.subscribe({
      filters: { kinds: [4] },
      relayUrls: ['wss://a.example'],
      subId: 'brezn-dm-history-0',
      onEvent: vi.fn(),
    })
    expect(fake.maps).toHaveLength(2)
    expect(fake.maps[0]?.params.id).toMatch(/^brezn-dm-history-0-\d+$/)
    expect(fake.maps[1]?.params.id).toMatch(/^brezn-dm-history-0-\d+$/)
    expect(fake.maps[0]?.params.id).not.toBe(fake.maps[1]?.params.id)
    first()
    second()
  })

  it('unsubscribe aborts an in-flight subscribe so a late event cannot revive it', () => {
    const fake = createFakePool()
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    const onEvent = vi.fn()
    const unsub = transport.subscribe({
      filters: { kinds: [1] },
      relayUrls: ['wss://a.example'],
      onEvent,
    })
    const signal = fake.maps[0]?.params.abort
    unsub()
    expect(signal?.aborted).toBe(true)
    fake.maps[0]?.params.onevent?.(signedEvent())
    expect(onEvent).not.toHaveBeenCalled()
  })

  it('publishUnsigned signs with the given secret and waits for one relay success', async () => {
    const fake = createFakePool()
    fake.pool.publish = (relays, event) => {
      fake.published.push({ relays: [...relays], event })
      return [Promise.reject(new Error('first down')), Promise.resolve('ok')]
    }
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    const sk = generateSecretKey()
    const skHex = bytesToHex(sk)
    const id = await transport.publishUnsigned(
      { kind: 1, content: 'signed', tags: [], created_at: 1_700_000_001 },
      skHex,
      ['wss://a.example', 'wss://b.example'],
    )
    expect(id).toMatch(/^[a-f0-9]{64}$/)
    expect(fake.published).toHaveLength(1)
    expect(fake.published[0]?.relays).toEqual(['wss://a.example', 'wss://b.example'])
    expect(fake.published[0]?.event.content).toBe('signed')
    expect(fake.published[0]?.event.pubkey).toBe(
      finalizeEvent(
        { kind: 1, content: 'signed', tags: [], created_at: 1_700_000_001 },
        hexToBytes(skHex),
      ).pubkey,
    )
  })

  it('publish fails when every relay rejects', async () => {
    const fake = createFakePool()
    fake.pool.publish = () => [Promise.reject(new Error('relay down'))]
    const transport = createSimplePoolRelayTransport(['wss://a.example'], {
      pool: fake.pool,
      liveConnectionsEnabled: true,
    })
    await expect(transport.publishSigned(signedEvent(), ['wss://a.example'])).rejects.toThrow(
      /relay down/,
    )
  })
})
