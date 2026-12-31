import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setSavedGeo5 } from './lastLocation'
import { grantBreznIndexedDbWrites } from './storage'
import { createNostrClient } from './nostrClient'
import type { Event, Filter } from './nostrPrimitives'
import type { RelayTransport, RelayTransportSubscribe } from './relayTransport'

type FakeSub = RelayTransportSubscribe & { stopped: boolean }

function createFakeTransport() {
  const subs: FakeSub[] = []
  const pinned: string[][] = []
  const transport: RelayTransport & { subs: FakeSub[]; pinned: string[][] } = {
    liveConnectionsEnabled: false,
    subs,
    pinned,
    connect() {},
    pinRelayUrls(urls) {
      pinned.push([...urls])
    },
    poolUrls() {
      return []
    },
    connectedRelayCount() {
      return 0
    },
    subscribe(req) {
      const rec: FakeSub = { ...req, stopped: false }
      subs.push(rec)
      return () => {
        rec.stopped = true
      }
    },
    async publishUnsigned() {
      return 'a'.repeat(64)
    },
    async publishSigned(event: Event) {
      return event.id
    },
  }
  return transport
}

describe('nostrClient relay transport seam', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
  })

  it('subscribeGrouped starts immediately and restarts on setRelays', () => {
    const transport = createFakeTransport()
    const client = createNostrClient(transport)
    client.setRelays(['wss://relay-a.example'])
    transport.subs.length = 0

    const unsub = client.subscribeGrouped([{ kinds: [1], limit: 5 }], { onevent: vi.fn() }, 'feed')
    expect(transport.subs).toHaveLength(1)
    expect(transport.subs[0]?.filters).toEqual([{ kinds: [1], limit: 5 }])
    expect(transport.subs[0]?.relayUrls).toEqual(client.getRelays())

    client.setRelays(['wss://relay-b.example'])
    expect(transport.subs[0]?.stopped).toBe(true)
    expect(transport.subs).toHaveLength(2)
    expect(transport.subs[1]?.stopped).toBe(false)
    expect(transport.subs[1]?.relayUrls).toEqual(['wss://relay-b.example'])

    unsub()
    expect(transport.subs[1]?.stopped).toBe(true)
  })

  it('keeps pinned grouped relays across a restart', () => {
    const transport = createFakeTransport()
    const client = createNostrClient(transport)
    client.setRelays(['wss://relay-a.example', 'wss://relay-b.example'])
    transport.subs.length = 0

    const pinned: Filter[] = [{ kinds: [1], search: 'brezn', limit: 5 }]
    client.subscribeGrouped(
      pinned,
      { onevent: vi.fn(), relayUrls: ['wss://relay-a.example'] },
      'search',
    )
    expect(transport.subs[0]?.relayUrls).toEqual(['wss://relay-a.example'])

    client.setRelays(['wss://relay-a.example', 'wss://relay-c.example'])
    const live = transport.subs.filter((s) => !s.stopped)
    expect(live).toHaveLength(1)
    expect(live[0]?.relayUrls).toEqual(['wss://relay-a.example'])
  })

  it('does not restart a grouped subscription after unsubscribe', () => {
    const transport = createFakeTransport()
    const client = createNostrClient(transport)
    client.setRelays(['wss://relay-a.example'])
    transport.subs.length = 0

    const unsub = client.subscribeGrouped([{ kinds: [1], limit: 1 }], { onevent: vi.fn() }, 'dm')
    unsub()
    client.setRelays(['wss://relay-b.example'])
    expect(transport.subs.every((s) => s.stopped)).toBe(true)
    expect(transport.subs).toHaveLength(1)
  })
})
