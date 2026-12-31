import { render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '../../i18n/i18n'
import type { BreznNostrClient } from '../../lib/nostrClient'
import { ProfileSettings } from './ProfileSettings'

function stubClient(profile: {
  name?: string
  displayName?: string
  picture?: string
  about?: string
}): BreznNostrClient {
  return {
    getMyProfile: vi.fn(async () => profile),
  } as unknown as BreznNostrClient
}

describe('ProfileSettings', () => {
  it('loads the kind-0 name field, not display_name', async () => {
    render(
      <ProfileSettings
        client={stubClient({
          name: 'alice',
          displayName: 'Alice Liddell',
          picture: '',
          about: 'hi',
        })}
        mediaEndpoint=""
      />,
    )

    const nameInput = await waitFor(() => {
      const el = document.getElementById('profile-name')
      expect(el).toBeTruthy()
      expect((el as HTMLInputElement).value).toBe('alice')
      return el as HTMLInputElement
    })
    expect(nameInput.value).toBe('alice')
  })
})
