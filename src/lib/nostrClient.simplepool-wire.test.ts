import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setSavedGeo5 } from './lastLocation'
import { grantBreznIndexedDbWrites } from './storage'
import { createNostrClient } from './nostrClient'
import { createSimplePoolRelayTransport, type RelayPool } from './simplePoolRelayTransport'
import type { Event, Filter } from './nostrPrimitives'

function createRecordingPool() {
  const maps: { requests: { url: string; filter: Filter }[]; params: { id?: string } }[] = []
  const published: { relays: string[]; event: Event }[] = []
  const pool: RelayPool = {
    subscribeMap(requests, params) {
      maps.push({ requests, params })
      return { close() {} }
    },
    publish(relays, event) {
      published.push({ relays: [...relays], event })
      return relays.map(async () => 'ok')
    },
    async ensureRelay() {
      return {}
    },
    listConnectionStatus() {
      return new Map()
    },
  }
  return { pool, maps, published }
}

describe('nostrClient SimplePool call shape', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
  })

  it('subscribe pins relayUrls to getRelays() after setRelays', () => {
    const rec = createRecordingPool()
    const transport = createSimplePoolRelayTransport(['wss://relay.damus.io'], {
      pool: rec.pool,
      liveConnectionsEnabled: true,
    })
    const client = createNostrClient(transport)
    client.setRelays(['wss://relay-a.example', 'wss://relay-b.example'])
    rec.maps.length = 0

    const unsub = client.subscribe({ kinds: [1], limit: 3 }, { onevent: vi.fn(), immediate: true })
    expect(rec.maps).toHaveLength(1)
    const urls = [...new Set(rec.maps[0]!.requests.map((r) => r.url))]
    expect(urls).toEqual(client.getRelays())
    unsub()
  })

  it('subscribeGrouped sends the same relayUrls as getRelays() and restarts after setRelays', () => {
    const rec = createRecordingPool()
    const transport = createSimplePoolRelayTransport(['wss://relay.damus.io'], {
      pool: rec.pool,
      liveConnectionsEnabled: true,
    })
    const client = createNostrClient(transport)
    client.setRelays(['wss://grouped-a.example'])
    rec.maps.length = 0

    const unsub = client.subscribeGrouped([{ kinds: [1], limit: 5 }], { onevent: vi.fn() }, 'feed')
    expect(rec.maps).toHaveLength(1)
    expect([...new Set(rec.maps[0]!.requests.map((r) => r.url))]).toEqual(client.getRelays())

    client.setRelays(['wss://grouped-b.example'])
    expect(rec.maps.length).toBeGreaterThanOrEqual(2)
    expect([...new Set(rec.maps.at(-1)!.requests.map((r) => r.url))]).toEqual(client.getRelays())
    unsub()
  })

  it('publish signs and sends only to getRelays()', async () => {
    const rec = createRecordingPool()
    const transport = createSimplePoolRelayTransport(['wss://relay.damus.io'], {
      pool: rec.pool,
      liveConnectionsEnabled: true,
    })
    const client = createNostrClient(transport)
    client.setRelays(['wss://publish-target.example'])

    await expect(client.publish({ kind: 1, content: 'relay-set-test', tags: [] })).resolves.toMatch(
      /^[a-f0-9]{64}$/i,
    )
    expect(rec.published).toHaveLength(1)
    expect(rec.published[0]?.relays).toEqual(client.getRelays())
    expect(rec.published[0]?.event.content).toBe('relay-set-test')
  })
})
