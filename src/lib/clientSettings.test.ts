import { describe, expect, it } from 'vitest'
import { createClientSettings, type ClientSettingsSlice } from './clientSettings'

function memoryStore(initial?: Partial<ClientSettingsSlice>) {
  let state: ClientSettingsSlice = {
    mutedTerms: [],
    blockedPubkeys: [],
    ...initial,
  }
  return {
    load: () => state,
    save: (patch: Partial<ClientSettingsSlice>) => {
      state = { ...state, ...patch }
    },
    selfPubkey: () => 'a'.repeat(64),
  }
}

describe('createClientSettings', () => {
  it('drops blocked pubkeys from the follow list', async () => {
    const store = memoryStore({
      followedPubkeys: ['b'.repeat(64), 'c'.repeat(64)],
    })
    const settings = createClientSettings(store)
    await settings.setBlockedPubkeys(['B'.repeat(64)])
    expect(settings.getBlockedPubkeys()).toEqual(['b'.repeat(64)])
    expect(settings.getFollowedPubkeys()).toEqual(['c'.repeat(64)])
  })

  it('does not follow self or blocked authors', () => {
    const store = memoryStore({ blockedPubkeys: ['b'.repeat(64)] })
    const settings = createClientSettings(store)
    settings.setFollowedPubkeys(['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)])
    expect(settings.getFollowedPubkeys()).toEqual(['c'.repeat(64)])
  })

  it('treats a null media endpoint as disabled', () => {
    const settings = createClientSettings(memoryStore())
    settings.setMediaUploadEndpoint(null)
    expect(settings.getMediaUploadEndpoint()).toBeUndefined()
  })
})
