import { bytesToHex } from '@noble/hashes/utils'
import { describe, expect, it, vi } from 'vitest'
import { createDmClient } from './dmClient'
import { generateSecretKey, getPublicKey, type Event } from './nostrPrimitives'
import type { RelayTransport, RelayTransportSubscribe } from './relayTransport'

function createFakeTransport() {
  const subs: RelayTransportSubscribe[] = []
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
    subscribe(req) {
      subs.push(req)
      return () => {}
    },
    async publishUnsigned() {
      return 'a'.repeat(64)
    },
    async publishSigned(event) {
      return event.id
    },
  }
  return { transport, subs }
}

describe('createDmClient', () => {
  it('uses a unique subId for overlapping conversation fetches', async () => {
    const sk = generateSecretKey()
    const identity = { skHex: bytesToHex(sk), pubkey: getPublicKey(sk) }
    const fake = createFakeTransport()
    const dm = createDmClient({
      ensureIdentity: () => identity,
      whenIdentityReady: Promise.resolve(),
      subscribe: () => () => {},
      publish: async () => 'b'.repeat(64),
      publishSigned: async (event) => event.id,
      getRelays: () => ['wss://relay.example'],
      transport: fake.transport,
      parseRelayUrlOrThrow: (input) => input,
    })

    const first = dm.getConversations()
    const second = dm.getConversations()
    await vi.waitFor(() => {
      expect(fake.subs).toHaveLength(2)
    })
    expect(fake.subs[0]?.subId).toBeTruthy()
    expect(fake.subs[1]?.subId).toBeTruthy()
    expect(fake.subs[0]?.subId).not.toBe(fake.subs[1]?.subId)

    fake.subs[0]?.onEose?.()
    fake.subs[1]?.onEose?.()
    await Promise.all([first, second])
  })

  it('publishes NIP-17 wraps and decrypts them for the recipient', async () => {
    const senderSk = generateSecretKey()
    const recipientSk = generateSecretKey()
    const sender = { skHex: bytesToHex(senderSk), pubkey: getPublicKey(senderSk) }
    const recipient = { skHex: bytesToHex(recipientSk), pubkey: getPublicKey(recipientSk) }
    const published: Event[] = []
    const fake = createFakeTransport()
    const senderDm = createDmClient({
      ensureIdentity: () => sender,
      whenIdentityReady: Promise.resolve(),
      subscribe: (_filter, opts) => {
        queueMicrotask(() => opts.oneose?.())
        return () => {}
      },
      publish: async () => 'b'.repeat(64),
      publishSigned: async (event) => {
        published.push(event)
        return event.id
      },
      getRelays: () => ['wss://relay.example'],
      transport: fake.transport,
      parseRelayUrlOrThrow: (input) => input,
    })
    const recipientDm = createDmClient({
      ensureIdentity: () => recipient,
      whenIdentityReady: Promise.resolve(),
      subscribe: () => () => {},
      publish: async () => 'b'.repeat(64),
      publishSigned: async (event) => event.id,
      getRelays: () => ['wss://relay.example'],
      transport: fake.transport,
      parseRelayUrlOrThrow: (input) => input,
    })

    const rumorId = await senderDm.sendDM(recipient.pubkey, 'hello peer')
    expect(rumorId).toMatch(/^[a-f0-9]{64}$/)
    expect(published.length).toBeGreaterThanOrEqual(2)
    const incoming = published.find((evt) =>
      evt.tags.some((t) => t[0] === 'p' && t[1] === recipient.pubkey),
    )
    expect(incoming).toBeTruthy()
    expect(recipientDm.decryptDM(incoming!)).toBe('hello peer')
    expect(recipientDm.interpretDM(incoming!)?.otherPubkey).toBe(sender.pubkey)
  })

  it('rejects empty messages and invalid recipient pubkeys', async () => {
    const sk = generateSecretKey()
    const identity = { skHex: bytesToHex(sk), pubkey: getPublicKey(sk) }
    const fake = createFakeTransport()
    const dm = createDmClient({
      ensureIdentity: () => identity,
      whenIdentityReady: Promise.resolve(),
      subscribe: () => () => {},
      publish: async () => 'b'.repeat(64),
      publishSigned: async (event) => event.id,
      getRelays: () => ['wss://relay.example'],
      transport: fake.transport,
      parseRelayUrlOrThrow: (input) => input,
    })

    await expect(dm.sendDM('not-a-pubkey', 'hi')).rejects.toThrow(/Invalid recipient/)
    await expect(dm.sendDM(identity.pubkey, '   ')).rejects.toThrow(/empty/)
  })
})
