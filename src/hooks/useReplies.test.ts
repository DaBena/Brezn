import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { BreznNostrClient } from '../lib/nostrClient'
import type { Event, Filter } from '../lib/nostrPrimitives'
import { threadReplyETagValues, useReplies } from './useReplies'

const ROOT_ID = 'c'.repeat(64)

function reply(partial: Partial<Event> & Pick<Event, 'id'>): Event {
  return {
    pubkey: 'd'.repeat(64),
    kind: 1,
    created_at: 10,
    tags: [
      ['e', ROOT_ID, '', 'root'],
      ['e', ROOT_ID, '', 'reply'],
    ],
    content: 'a reply',
    sig: 'e'.repeat(128),
    ...partial,
  }
}

describe('threadReplyETagValues', () => {
  test('starts with root and appends unique reply ids', () => {
    expect(threadReplyETagValues('root', ['a', 'b', 'a', '', 'root'])).toEqual(['root', 'a', 'b'])
  })
})

describe('useReplies', () => {
  afterEach(() => {
    cleanup()
  })

  test('keeps matching replies and drops blocked or muted ones', async () => {
    let onEvent: ((evt: Event) => void) | undefined
    const subscribe = vi.fn((_filter: Filter, opts: { onevent: (evt: Event) => void }) => {
      onEvent = opts.onevent
      return () => {}
    })
    const client = { subscribe } as unknown as BreznNostrClient
    const blocked = 'f'.repeat(64)

    const { result } = renderHook(() =>
      useReplies({
        client,
        rootId: ROOT_ID,
        mutedTerms: ['spamword'],
        blockedPubkeys: [blocked],
        isOffline: false,
      }),
    )

    await waitFor(() => {
      expect(subscribe).toHaveBeenCalled()
    })

    const kept = reply({ id: '1'.repeat(64), content: 'visible reply' })
    act(() => {
      onEvent?.(kept)
      onEvent?.(reply({ id: '2'.repeat(64), pubkey: blocked, content: 'blocked reply' }))
      onEvent?.(reply({ id: '3'.repeat(64), content: 'contains spamword here' }))
    })

    await waitFor(() => {
      expect(result.current.replies.map((evt) => evt.id)).toEqual([kept.id])
    })
  })
})
