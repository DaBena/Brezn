import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../i18n/i18n'
import type { Event } from '../lib/nostrPrimitives'
import type { BreznNostrClient } from '../lib/nostrClient'
import { ThreadSheet } from './ThreadSheet'
import { ToastProvider } from './Toast'

afterEach(() => {
  cleanup()
})

function stubClient(): BreznNostrClient {
  return {
    subscribe: vi.fn(() => () => {}),
    getPublicIdentity: () => ({ pubkey: 'a'.repeat(64), npub: 'npub1test' }),
  } as unknown as BreznNostrClient
}

const root: Event = {
  id: 'c'.repeat(64),
  pubkey: 'd'.repeat(64),
  kind: 1,
  created_at: 1,
  tags: [],
  content: 'root post',
  sig: 'e'.repeat(128),
}

describe('ThreadSheet reply failures', () => {
  it('keeps the reply text when publish rejects', async () => {
    const onPublishReply = vi.fn(async () => {
      throw new Error('Reply publish failed')
    })

    render(
      <ToastProvider>
        <ThreadSheet
          open
          onClose={() => {}}
          root={root}
          feedProfilesByPubkey={new Map()}
          client={stubClient()}
          mutedTerms={[]}
          blockedPubkeys={[]}
          isOffline={false}
          viewerPoint={null}
          onPublishReply={onPublishReply}
          reactionsByNoteId={{}}
          canReact
          onReact={() => {}}
        />
      </ToastProvider>,
    )

    const reply = screen.getByTestId('thread-reply')
    fireEvent.change(reply, { target: { value: 'keep this reply' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))

    await waitFor(() => {
      expect(screen.getByText('Reply publish failed')).toBeTruthy()
    })
    expect((screen.getByTestId('thread-reply') as HTMLTextAreaElement).value).toBe(
      'keep this reply',
    )
    expect(onPublishReply).toHaveBeenCalledWith('keep this reply')
  })
})
