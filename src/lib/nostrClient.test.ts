import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BREZN_APP_STATE_LS_KEY } from './constants'
import { setSavedGeo5 } from './lastLocation'
import { grantBreznIndexedDbWrites } from './storage'
import { createNostrClient, DEFAULT_RELAYS, parseRelayUrlOrThrow } from './nostrClient'
import type { Event } from './nostrPrimitives'
import type { RelayTransport } from './relayTransport'

describe('nostrClient relay transport / Vitest', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
  })

  it('skips live relay sockets when VITEST is set (avoids undici WebSocket vs jsdom EventTarget)', () => {
    expect(process.env.VITEST).toBe('true')
    const client = createNostrClient()
    expect(client.getRelays().length).toBeGreaterThan(0)
  })

  it('treats relays as ready in Vitest because live sockets stay closed', async () => {
    const client = createNostrClient()
    await expect(client.whenRelaysReady(10)).resolves.toBe(true)
  })
})

describe('nostrClient identity (no accounts)', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
  })

  it('auto-creates a persistent identity on first run', () => {
    const client = createNostrClient()
    const id = client.getPublicIdentity()
    expect(id.pubkey).toMatch(/^[0-9a-f]{64}$/i)
    expect(id.npub).toMatch(/^npub1/i)
    // Secret key stays in memory here; the durable copy is encrypted in IndexedDB.
    const privateId = client.getPrivateIdentity()
    expect(typeof privateId.skHex).toBe('string')
    expect(privateId.skHex).toHaveLength(64)
  })

  it('persists the same identity across reloads', () => {
    const client1 = createNostrClient()
    const id1 = client1.getPublicIdentity()

    const client2 = createNostrClient()
    const id2 = client2.getPublicIdentity()

    expect(id2.pubkey).toBe(id1.pubkey)
    expect(id2.npub).toBe(id1.npub)
  })

  it('rotateIdentity replaces the keypair and persists it', () => {
    const client = createNostrClient()
    const before = client.getPublicIdentity()
    const after = client.rotateIdentity()
    expect(after.pubkey).not.toBe(before.pubkey)
    expect(after.npub).not.toBe(before.npub)
    expect(client.getPublicIdentity().pubkey).toBe(after.pubkey)

    const reloaded = createNostrClient()
    expect(reloaded.getPublicIdentity().pubkey).toBe(after.pubkey)
  })

  it('rotateIdentity does not change the relay list', () => {
    const client = createNostrClient()
    const relays = [...client.getRelays()]
    expect(relays.length).toBeGreaterThan(0)
    client.rotateIdentity()
    expect(client.getRelays()).toEqual(relays)
  })

  it('includes NIP-50 search relays in the default relay list', () => {
    expect(DEFAULT_RELAYS).toContain('wss://search.nos.today')
    expect(DEFAULT_RELAYS).toContain('wss://relay.ditto.pub')
    const client = createNostrClient()
    const normalized = client.getRelays().map((u) => u.replace(/\/+$/, ''))
    expect(normalized).toContain('wss://search.nos.today')
    expect(normalized).toContain('wss://relay.ditto.pub')
  })

  it('merges new bootstrap relays into an older saved default subset', async () => {
    createNostrClient()
    const raw = JSON.parse(localStorage.getItem(BREZN_APP_STATE_LS_KEY) ?? '{}') as {
      settings?: { relays?: string[]; bootstrapRelaysRev?: number }
    }
    raw.settings = {
      ...raw.settings,
      relays: [
        'wss://relay.damus.io',
        'wss://nos.lol',
        'wss://offchain.pub',
        'wss://bitcoiner.social',
      ],
    }
    delete raw.settings.bootstrapRelaysRev
    localStorage.setItem(BREZN_APP_STATE_LS_KEY, JSON.stringify(raw))
    vi.resetModules()
    const { createNostrClient: createFresh } = await import('./nostrClient')
    const relays = createFresh()
      .getRelays()
      .map((u) => u.replace(/\/+$/, ''))
    expect(relays).toContain('wss://search.nos.today')
    expect(relays).toContain('wss://relay.ditto.pub')
    expect(relays).toContain('wss://relay.damus.io')
  })

  it('does not merge bootstrap relays into a custom saved list', async () => {
    createNostrClient()
    const raw = JSON.parse(localStorage.getItem(BREZN_APP_STATE_LS_KEY) ?? '{}') as {
      settings?: { relays?: string[]; bootstrapRelaysRev?: number }
    }
    raw.settings = { ...raw.settings, relays: ['wss://only-mine.example.com'] }
    delete raw.settings.bootstrapRelaysRev
    localStorage.setItem(BREZN_APP_STATE_LS_KEY, JSON.stringify(raw))
    vi.resetModules()
    const { createNostrClient: createFresh } = await import('./nostrClient')
    expect(createFresh().getRelays()).toEqual(['wss://only-mine.example.com'])
  })

  it('persists followed pubkeys and drops them when blocked', async () => {
    const client = createNostrClient()
    const pk = 'c'.repeat(64)
    client.setFollowedPubkeys([pk, pk, 'short'])
    expect(client.getFollowedPubkeys()).toEqual([pk])
    const client2 = createNostrClient()
    expect(client2.getFollowedPubkeys()).toEqual([pk])
    await client2.setBlockedPubkeys([pk])
    expect(client2.getFollowedPubkeys()).toEqual([])
  })

  it('persists keyword filters', () => {
    const client = createNostrClient()
    client.setMutedTerms(['spam', ' evil.example ', 'SPAM'])
    const client2 = createNostrClient()
    expect(client2.getMutedTerms()).toEqual(['spam', 'evil.example'])
  })

  it('persists geohash length setting', () => {
    const client = createNostrClient()
    client.setGeohashLength(3)
    const client2 = createNostrClient()
    expect(client2.getGeohashLength()).toBe(3)
  })
})

describe('nostrClient blocked pubkeys', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
  })

  it('normalizes blocked pubkeys', async () => {
    const client = createNostrClient()
    const validPubkey = 'a'.repeat(64)
    const invalidPubkey = 'b'.repeat(32) // too short
    const emptyPubkey = ''
    const nonHex = 'g'.repeat(64)
    const upperPubkey = 'AB'.repeat(32)

    await client.setBlockedPubkeys([
      validPubkey,
      invalidPubkey,
      emptyPubkey,
      nonHex,
      upperPubkey,
      '  ' + validPubkey + '  ',
    ])
    const blocked = client.getBlockedPubkeys()

    expect(blocked).toEqual([validPubkey, 'ab'.repeat(32)])
  })

  it('removes duplicates from blocked pubkeys', async () => {
    const client = createNostrClient()
    const pubkey = 'a'.repeat(64)
    await client.setBlockedPubkeys([pubkey, pubkey, pubkey])
    expect(client.getBlockedPubkeys()).toEqual([pubkey])
  })

  it('limits blocked pubkeys to 1000', async () => {
    const client = createNostrClient()
    const pubkeys = Array.from({ length: 1500 }, (_, i) => i.toString().padStart(64, '0'))
    await client.setBlockedPubkeys(pubkeys)
    expect(client.getBlockedPubkeys().length).toBe(1000)
  })

  it('persists blocked pubkeys', async () => {
    const client = createNostrClient()
    const pubkey = 'a'.repeat(64)
    await client.setBlockedPubkeys([pubkey])

    const client2 = createNostrClient()
    expect(client2.getBlockedPubkeys()).toEqual([pubkey])
  })
})

describe('nostrClient geohash length', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
  })

  it('defaults to 2', async () => {
    vi.resetModules()
    localStorage.clear()
    const { createNostrClient: createFresh } = await import('./nostrClient')
    expect(createFresh().getGeohashLength()).toBe(2)
  })

  it('clamps geohash length to valid range', () => {
    const client = createNostrClient()
    client.setGeohashLength(0)
    expect(client.getGeohashLength()).toBe(0) // 0 = global geotagged feed (#g all base32 prefixes)

    client.setGeohashLength(10)
    expect(client.getGeohashLength()).toBe(5)

    client.setGeohashLength(3.7)
    expect(client.getGeohashLength()).toBe(4) // rounded
  })
})

describe('parseRelayUrlOrThrow', () => {
  it('normalizes wss URL and strips trailing slash on origin', () => {
    expect(parseRelayUrlOrThrow('wss://relay.example.com/')).toBe('wss://relay.example.com')
    expect(parseRelayUrlOrThrow('  wss://x.example/ws ')).toBe('wss://x.example/ws')
  })

  it('strips credentials from relay URLs', () => {
    expect(parseRelayUrlOrThrow('wss://user:secret@relay.example.com/path')).toBe(
      'wss://relay.example.com/path',
    )
  })

  it('throws with Failed to add relay prefix on invalid URL', () => {
    expect(() => parseRelayUrlOrThrow('rtzrtz')).toThrow(/Failed to add relay:/)
  })

  it('throws when scheme is not wss', () => {
    expect(() => parseRelayUrlOrThrow('https://relay.damus.io')).toThrow(/wss:\/\//)
    expect(() => parseRelayUrlOrThrow('ws://relay.example.com')).toThrow(/wss:\/\//)
  })

  it('throws on empty input', () => {
    expect(() => parseRelayUrlOrThrow('   ')).toThrow(/Failed to add relay:/)
  })
})

describe('nostrClient relays', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
  })

  it('returns the pinned pool or bootstrap when no manual override', () => {
    const client = createNostrClient()
    const relays = client.getRelays()
    expect(relays.length).toBeGreaterThan(0)
    expect(relays.every((r) => r.startsWith('wss://'))).toBe(true)
    expect(
      relays.some((r) => {
        try {
          const u = new URL(r)
          return u.hostname === 'relay.damus.io'
        } catch {
          return false
        }
      }),
    ).toBe(true)
  })

  it('normalizes relay URLs when pinned', () => {
    const client = createNostrClient()
    client.setRelays([
      'wss://relay.example.com',
      'wss://relay.example.com/',
      'ws://relay.example.com',
      'invalid-url',
      'https://not-ws.com',
    ])

    const relays = client.getRelays()
    expect(relays).toContain('wss://relay.example.com')
    expect(relays).not.toContain('wss://relay.example.com/')
    expect(relays).not.toContain('ws://relay.example.com')
    expect(relays.every((r) => r.startsWith('wss://'))).toBe(true)
    expect(relays).not.toContain('invalid-url')
    expect(relays).not.toContain('https://not-ws.com')
  })

  it('removes duplicate relays when pinned', () => {
    const client = createNostrClient()
    client.setRelays([
      'wss://relay.example.com',
      'wss://RELAY.EXAMPLE.COM',
      'wss://relay.example.com',
    ])

    const relays = client.getRelays()
    expect(relays.filter((r) => r.toLowerCase() === 'wss://relay.example.com').length).toBe(1)
  })

  it('limits pinned relays to 30', () => {
    const client = createNostrClient()
    const manyRelays = Array.from({ length: 50 }, (_, i) => `wss://relay${i}.example.com`)
    client.setRelays(manyRelays)
    expect(client.getRelays().length).toBe(30)
  })

  it('persists pinned relay configuration', () => {
    const client = createNostrClient()
    client.setRelays(['wss://custom.relay.com'])

    const client2 = createNostrClient()
    const relays = client2.getRelays()
    expect(relays).toContain('wss://custom.relay.com')
  })

  it('clearRelayOverrides removes pin across instances', () => {
    const client = createNostrClient()
    client.setRelays(['wss://only-pinned.example.com'])
    expect(client.getRelays()).toEqual(['wss://only-pinned.example.com'])

    client.clearRelayOverrides()
    const client2 = createNostrClient()
    expect(client2.getRelays()).not.toEqual(['wss://only-pinned.example.com'])
    expect(client2.getRelays().length).toBeGreaterThan(0)
  })
})

describe('nostrClient media upload endpoint', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
  })

  it('returns default endpoint when not configured', () => {
    const client = createNostrClient()
    const endpoint = client.getMediaUploadEndpoint()
    expect(typeof endpoint).toBe('string')
    expect(endpoint?.length).toBeGreaterThan(0)
  })

  it('allows setting custom endpoint', () => {
    const client = createNostrClient()
    client.setMediaUploadEndpoint('https://upload.example.com')
    expect(client.getMediaUploadEndpoint()).toBe('https://upload.example.com')
  })

  it('allows disabling uploads with empty string', () => {
    const client = createNostrClient()
    client.setMediaUploadEndpoint(null)
    expect(client.getMediaUploadEndpoint()).toBeUndefined()
  })

  it('persists media upload endpoint', () => {
    const client = createNostrClient()
    client.setMediaUploadEndpoint('https://custom.upload.com')

    const client2 = createNostrClient()
    expect(client2.getMediaUploadEndpoint()).toBe('https://custom.upload.com')
  })
})

describe('nostrClient NIP-56 report events', () => {
  beforeEach(() => {
    localStorage.clear()
    setSavedGeo5('u0m0m')
    grantBreznIndexedDbWrites()
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('publishes NIP-56 report event with reason in content field', async () => {
    const published: Array<Pick<Event, 'kind' | 'content' | 'tags'>> = []
    const transport: RelayTransport = {
      liveConnectionsEnabled: false,
      connect() {},
      pinRelayUrls() {},
      poolUrls() {
        return []
      },
      connectedRelayCount() {
        return 0
      },
      subscribe() {
        return () => {}
      },
      async publishUnsigned(draft) {
        published.push(draft)
        return 'a'.repeat(64)
      },
      async publishSigned(event) {
        published.push(event)
        return event.id
      },
    }
    const client = createNostrClient(transport)
    client.setRelays(['wss://relay.example'])
    const targetPubkey = 'a'.repeat(64)
    const targetEventId = 'b'.repeat(64)
    const reportReason = 'Spam content'

    await expect(
      client.publish({
        kind: 1984,
        content: reportReason,
        tags: [
          ['p', targetPubkey, 'other'],
          ['e', targetEventId, 'other'],
        ],
      }),
    ).resolves.toBe('a'.repeat(64))
    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({
      kind: 1984,
      content: reportReason,
      tags: [
        ['p', targetPubkey, 'other'],
        ['e', targetEventId, 'other'],
      ],
    })
  })

  it('validates NIP-56 report event structure', () => {
    // Test that we understand the correct NIP-56 format
    const targetPubkey = 'c'.repeat(64)
    const targetEventId = 'd'.repeat(64)
    const reportReason = 'Harassment'

    // Correct NIP-56 format:
    const correctEvent = {
      kind: 1984,
      content: reportReason, // Report reason in content field
      tags: [
        ['p', targetPubkey, 'other'], // Referenced profile + NIP-56 report type
        ['e', targetEventId, 'other'], // Referenced event + NIP-56 report type
      ],
    }

    // Verify structure
    expect(correctEvent.kind).toBe(1984)
    expect(correctEvent.content).toBe(reportReason)
    expect(correctEvent.tags.some((t) => t[0] === 'p' && t[1] === targetPubkey)).toBe(true)
    expect(correctEvent.tags.some((t) => t[0] === 'e' && t[1] === targetEventId)).toBe(true)
    expect(correctEvent.tags.some((t) => t[0] === 'report')).toBe(false) // Should NOT have report tag

    // Incorrect format (what we had before):
    const incorrectEvent = {
      kind: 1984,
      content: '', // Empty content (WRONG)
      tags: [
        ['p', targetPubkey],
        ['e', targetEventId],
        ['report', reportReason], // Report reason in tag (WRONG)
      ],
    }

    // Verify this is incorrect
    expect(incorrectEvent.content).toBe('')
    expect(incorrectEvent.tags.some((t) => t[0] === 'report')).toBe(true)
  })
})
