import { describe, expect, it, vi } from 'vitest'
import type { BreznNostrClient } from '../lib/nostrClient'
import { probeRelayHonorsSearch } from './useSearch'

describe('probeRelayHonorsSearch', () => {
  it('treats EOSE with no events as search support', async () => {
    const subscribeGrouped = vi.fn((_filters, opts) => {
      opts.oneose?.()
      return () => {}
    })
    const client = { subscribeGrouped } as unknown as BreznNostrClient
    await expect(probeRelayHonorsSearch(client, 'wss://search.example')).resolves.toBe(true)
  })

  it('does not treat a relay close mapped onto EOSE as search support', async () => {
    const subscribeGrouped = vi.fn((_filters, opts) => {
      opts.oneose?.()
      opts.onclose?.(['wss://127.0.0.1:1: connection failed'])
      return () => {}
    })
    const client = { subscribeGrouped } as unknown as BreznNostrClient
    await expect(probeRelayHonorsSearch(client, 'wss://127.0.0.1:1')).resolves.toBe(false)
  })

  it('treats any probe event as evidence the relay ignored search', async () => {
    const subscribeGrouped = vi.fn((_filters, opts) => {
      opts.onevent?.({
        id: 'a'.repeat(64),
        pubkey: 'b'.repeat(64),
        created_at: 1,
        kind: 1,
        tags: [],
        content: 'ignored search',
        sig: 'c'.repeat(128),
      })
      opts.oneose?.()
      return () => {}
    })
    const client = { subscribeGrouped } as unknown as BreznNostrClient
    await expect(probeRelayHonorsSearch(client, 'wss://search.example')).resolves.toBe(false)
  })
})
