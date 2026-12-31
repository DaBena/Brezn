import { describe, expect, it, vi } from 'vitest'
import type { BreznNostrClient } from './nostrClient'
import { publishReportAndBlock } from './blockUser'

describe('publishReportAndBlock', () => {
  it('publishes a NIP-56 report when a reason is given, then blocks', async () => {
    const client = { publish: vi.fn(async () => 'a'.repeat(64)) } as unknown as BreznNostrClient
    const onBlockUser = vi.fn(async () => {})
    await publishReportAndBlock({
      client,
      pubkey: 'b'.repeat(64),
      eventId: 'c'.repeat(64),
      reason: '  spam  ',
      onBlockUser,
    })
    expect(client.publish).toHaveBeenCalledWith({
      kind: 1984,
      content: 'spam',
      tags: [
        ['p', 'b'.repeat(64), 'other'],
        ['e', 'c'.repeat(64), 'other'],
      ],
    })
    expect(onBlockUser).toHaveBeenCalledWith('b'.repeat(64))
  })

  it('blocks without a report when the reason is empty', async () => {
    const client = { publish: vi.fn(async () => 'a'.repeat(64)) } as unknown as BreznNostrClient
    const onBlockUser = vi.fn(async () => {})
    await publishReportAndBlock({
      client,
      pubkey: 'b'.repeat(64),
      reason: '   ',
      onBlockUser,
    })
    expect(client.publish).not.toHaveBeenCalled()
    expect(onBlockUser).toHaveBeenCalledWith('b'.repeat(64))
  })
})
