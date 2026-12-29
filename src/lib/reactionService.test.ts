import { describe, expect, it, vi } from 'vitest'
import type { Event } from './nostrPrimitives'
import type { BreznNostrClient } from './nostrClient'
import { reactToPost } from './reactionService'

function note(): Event {
  return {
    id: 'a'.repeat(64),
    pubkey: 'b'.repeat(64),
    kind: 1,
    created_at: 1,
    tags: [],
    content: 'hi',
    sig: 'c'.repeat(128),
  }
}

describe('reactToPost', () => {
  it('publishes a kind-7 plus reaction and calls onSuccess', async () => {
    const client = { publish: vi.fn(async () => 'd'.repeat(64)) } as unknown as BreznNostrClient
    const onSuccess = vi.fn()
    const evt = note()
    await reactToPost(client, evt, 'e'.repeat(64), onSuccess)
    expect(client.publish).toHaveBeenCalledWith({
      kind: 7,
      content: '+',
      tags: [
        ['e', evt.id],
        ['p', evt.pubkey],
      ],
    })
    expect(onSuccess).toHaveBeenCalledOnce()
  })

  it('forwards publish errors to onError', async () => {
    const client = {
      publish: vi.fn(async () => {
        throw new Error('relay down')
      }),
    } as unknown as BreznNostrClient
    const onError = vi.fn()
    await reactToPost(client, note(), 'e'.repeat(64), undefined, onError)
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0]![0]).toMatchObject({ message: 'relay down' })
  })

  it('throws when publish fails and no onError is given', async () => {
    const client = {
      publish: vi.fn(async () => {
        throw new Error('relay down')
      }),
    } as unknown as BreznNostrClient
    await expect(reactToPost(client, note(), 'e'.repeat(64))).rejects.toThrow(/relay down/)
  })
})
