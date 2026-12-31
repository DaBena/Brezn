import { describe, expect, it } from 'vitest'
import {
  applyProfilePatch,
  mergeProfileRecords,
  nicknameFromEvent,
  parseKind0Object,
  parseKind0Profile,
  pickNewerProfile,
  profileFromKind0,
  profileHasDisplayFields,
  resolvePostDisplayName,
  resolveProfileDisplayName,
} from './profileMeta'

describe('parseKind0Profile', () => {
  it('reads name, display_name, picture and about', () => {
    expect(
      parseKind0Profile(
        JSON.stringify({
          name: '  alice  ',
          display_name: ' Alice Liddell ',
          picture: ' https://example.com/a.png ',
          about: ' hi ',
        }),
      ),
    ).toEqual({
      name: 'alice',
      displayName: 'Alice Liddell',
      picture: 'https://example.com/a.png',
      about: 'hi',
    })
  })

  it('ignores empty strings, non-strings and invalid JSON', () => {
    expect(parseKind0Profile('{"name":"  ","display_name":1}')).toEqual({
      name: undefined,
      displayName: undefined,
      picture: undefined,
      about: undefined,
    })
    expect(parseKind0Profile('not-json')).toEqual({})
    expect(parseKind0Profile('[]')).toEqual({})
  })
})

describe('parseKind0Object', () => {
  it('returns a shallow copy of a kind-0 object', () => {
    expect(parseKind0Object('{"name":"a","nip05":"a@example.com"}')).toEqual({
      name: 'a',
      nip05: 'a@example.com',
    })
  })

  it('returns null for invalid JSON', () => {
    expect(parseKind0Object('{')).toBeNull()
  })
})

describe('pickNewerProfile', () => {
  it('keeps the newer kind-0 and replaces fields instead of merging stale ones', () => {
    const current = profileFromKind0('pk', '{"name":"old","about":"keep?"}', 10)
    const incoming = profileFromKind0('pk', '{"name":"new"}', 11)
    expect(pickNewerProfile(current, incoming)).toMatchObject({
      name: 'new',
      about: undefined,
      kind0CreatedAt: 11,
    })
  })

  it('ignores an older incoming profile', () => {
    const current = profileFromKind0('pk', '{"name":"live"}', 20)
    const incoming = profileFromKind0('pk', '{"name":"cache"}', 19)
    expect(pickNewerProfile(current, incoming).name).toBe('live')
  })
})

describe('mergeProfileRecords', () => {
  it('lets the newer timestamp win and does not revive dropped fields', () => {
    const older = profileFromKind0('pk', '{"name":"old","picture":"https://old"}', 1)
    const newer = profileFromKind0('pk', '{"name":"new"}', 2)
    expect(mergeProfileRecords(newer, older)).toMatchObject({
      name: 'new',
      picture: undefined,
      kind0CreatedAt: 2,
    })
    expect(mergeProfileRecords(older, newer)?.name).toBe('new')
  })

  it('fills gaps when timestamps are equal or missing', () => {
    expect(
      mergeProfileRecords(
        { pubkey: 'pk', name: 'sheet' },
        { pubkey: 'pk', picture: 'https://feed', displayName: 'Feed' },
      ),
    ).toMatchObject({
      name: 'sheet',
      picture: 'https://feed',
      displayName: 'Feed',
    })
  })
})

describe('display names', () => {
  const glub = {
    tags: [
      ['g', '9'],
      ['n', '  🌴   🌫   🦌  '],
    ],
  }

  it('reads a trimmed n-tag and skips empty duplicates', () => {
    expect(
      nicknameFromEvent({
        tags: [
          ['n', '  '],
          ['n', 'nick'],
        ],
      }),
    ).toBe('nick')
    expect(nicknameFromEvent(glub)).toBe('🌴   🌫   🦌')
  })

  it('prefers the event nickname on a post, then display_name, then name', () => {
    expect(
      resolvePostDisplayName({
        event: glub,
        profile: { name: 'alice', displayName: 'Alice' },
      }),
    ).toBe('🌴   🌫   🦌')
    expect(resolvePostDisplayName({ profile: { name: 'alice', displayName: 'Alice' } })).toBe(
      'Alice',
    )
    expect(resolvePostDisplayName({ profile: { name: 'alice' } })).toBe('alice')
    expect(resolvePostDisplayName({})).toBeNull()
  })

  it('prefers kind 0 on a profile header and falls back to the newest note nickname', () => {
    expect(
      resolveProfileDisplayName({
        profile: { displayName: 'Alice' },
        events: [{ created_at: 9, tags: [['n', 'nick']] }],
      }),
    ).toBe('Alice')
    expect(
      resolveProfileDisplayName({
        events: [
          { created_at: 1, tags: [['n', 'old']] },
          { created_at: 3, tags: [['n', 'new']] },
        ],
      }),
    ).toBe('new')
  })
})

describe('applyProfilePatch', () => {
  it('keeps unknown fields and clears emptied Brezn fields', () => {
    expect(
      applyProfilePatch(
        {
          name: 'alice',
          display_name: 'Alice',
          nip05: 'alice@example.com',
          picture: 'https://old',
          about: 'hi',
        },
        { name: 'bob', picture: '', about: 'yo' },
      ),
    ).toEqual({
      name: 'bob',
      display_name: 'Alice',
      nip05: 'alice@example.com',
      about: 'yo',
    })
  })

  it('writes and clears display_name from displayName', () => {
    expect(
      applyProfilePatch({ name: 'alice', display_name: 'Alice' }, { displayName: 'Bob' }),
    ).toEqual({
      name: 'alice',
      display_name: 'Bob',
    })
    expect(
      applyProfilePatch({ name: 'alice', display_name: 'Alice' }, { displayName: '' }),
    ).toEqual({ name: 'alice' })
  })

  it('starts from an empty object when there is no previous profile', () => {
    expect(applyProfilePatch(null, { name: 'bob' })).toEqual({ name: 'bob' })
  })
})

describe('profileHasDisplayFields', () => {
  it('treats display_name-only metadata as present', () => {
    expect(profileHasDisplayFields({ displayName: 'Alice' })).toBe(true)
    expect(profileHasDisplayFields({})).toBe(false)
  })
})
