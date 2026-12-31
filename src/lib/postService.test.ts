import { describe, expect, it, vi } from 'vitest'
import type { Event } from './nostrPrimitives'
import type { BreznNostrClient } from './nostrClient'
import { generateGeohashTags } from './geo'
import {
  PUBLISH_LOCATION_MISSING,
  deletePost,
  deletePosts,
  publishPost,
  publishReply,
} from './postService'

function mockClient(): BreznNostrClient {
  return {
    publish: vi.fn(async () => 'a'.repeat(64)),
  } as unknown as BreznNostrClient
}

function note(partial: Partial<Event> & Pick<Event, 'id' | 'pubkey'>): Event {
  return {
    kind: 1,
    created_at: 1,
    tags: [],
    content: '',
    sig: 'b'.repeat(128),
    ...partial,
  }
}

describe('publishPost', () => {
  it('throws when no location is available', async () => {
    const client = mockClient()
    await expect(publishPost(client, 'hello', null)).rejects.toThrow(PUBLISH_LOCATION_MISSING)
    expect(client.publish).not.toHaveBeenCalled()
  })

  it('publishes a kind-1 note with hierarchical g tags from the viewer cell', async () => {
    const client = mockClient()
    await publishPost(client, 'hello', 'u0m1x')
    expect(client.publish).toHaveBeenCalledWith({
      kind: 1,
      content: 'hello',
      tags: generateGeohashTags('u0m1x').map((g) => ['g', g]),
    })
  })

  it('uses the publish override instead of the viewer cell', async () => {
    const client = mockClient()
    await publishPost(client, 'hello', 'u0m1x', 'u33d8')
    expect(client.publish).toHaveBeenCalledWith({
      kind: 1,
      content: 'hello',
      tags: generateGeohashTags('u33d8').map((g) => ['g', g]),
    })
  })
})

describe('publishReply', () => {
  const root = note({ id: 'c'.repeat(64), pubkey: 'd'.repeat(64) })

  it('skips empty replies', async () => {
    const client = mockClient()
    await publishReply(client, root, '   ')
    expect(client.publish).not.toHaveBeenCalled()
  })

  it('publishes NIP-10 reply tags without g tags', async () => {
    const client = mockClient()
    await publishReply(client, root, '  hi  ')
    expect(client.publish).toHaveBeenCalledWith({
      kind: 1,
      content: 'hi',
      tags: [
        ['e', root.id, '', 'root'],
        ['e', root.id, '', 'reply'],
        ['p', root.pubkey],
      ],
    })
  })
})

describe('deletePosts', () => {
  const me = 'e'.repeat(64)
  const own = note({ id: '1'.repeat(64), pubkey: me })
  const other = note({ id: '2'.repeat(64), pubkey: 'f'.repeat(64) })

  it('refuses to delete someone else’s event', async () => {
    const client = mockClient()
    await expect(deletePost(client, other, me)).rejects.toThrow(/own posts/)
    expect(client.publish).not.toHaveBeenCalled()
  })

  it('publishes one kind-5 event for unique own ids', async () => {
    const client = mockClient()
    await deletePosts(client, [own, own], me)
    expect(client.publish).toHaveBeenCalledWith({
      kind: 5,
      content: '',
      tags: [['e', own.id]],
    })
  })
})
