import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '../i18n/i18n'
import type { BreznNostrClient } from '../lib/nostrClient'
import { SettingsSheet } from './SettingsSheet'
import { ToastProvider } from './Toast'

function stubClient(opts: {
  profile: { name?: string; displayName?: string; picture?: string; about?: string }
  updateProfile: ReturnType<typeof vi.fn>
}): BreznNostrClient {
  return {
    getTheme: () => 'light',
    setTheme: vi.fn(),
    getMediaUploadEndpoint: () => undefined,
    setMediaUploadEndpoint: vi.fn(),
    getRelays: () => ['wss://relay.example'],
    getMutedTerms: () => [],
    setMutedTerms: vi.fn(),
    getBlockedPubkeys: () => [],
    setBlockedPubkeys: vi.fn(async () => {}),
    getFollowedPubkeys: () => [],
    setFollowedPubkeys: vi.fn(),
    getPublicIdentity: () => ({ pubkey: 'a'.repeat(64), npub: 'npub1test' }),
    getPrivateIdentity: () => ({ skHex: 'b'.repeat(64), nsec: 'nsec1test' }),
    getSkProtection: () => 'device',
    getMyProfile: vi.fn(async () => opts.profile),
    updateProfile: opts.updateProfile,
  } as unknown as BreznNostrClient
}

describe('SettingsSheet profile save', () => {
  it('does not overwrite kind-0 name with display_name when only about changes', async () => {
    const updateProfile = vi.fn(
      async (_patch: { name?: string; displayName?: string; picture?: string; about?: string }) =>
        'c'.repeat(64),
    )
    const onClose = vi.fn()

    render(
      <ToastProvider>
        <SettingsSheet
          open
          onClose={onClose}
          client={stubClient({
            profile: {
              name: 'alice',
              displayName: 'Alice Liddell',
              picture: '',
              about: 'old',
            },
            updateProfile,
          })}
          geohashLength={2}
          geoCell={null}
          onGeohashLengthChange={() => {}}
        />
      </ToastProvider>,
    )

    const about = await screen.findByLabelText('About')
    await waitFor(() => {
      expect((about as HTMLTextAreaElement).value).toBe('old')
    })
    fireEvent.change(about, { target: { value: 'new bio' } })
    fireEvent.click(screen.getByTestId('sheet-close'))

    await waitFor(() => {
      expect(updateProfile).toHaveBeenCalledTimes(1)
    })
    expect(updateProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'alice',
        about: 'new bio',
      }),
    )
    const patch = updateProfile.mock.calls[0]?.[0]
    expect(patch?.name).toBe('alice')
    expect(patch?.displayName).toBeUndefined()
  })
})
