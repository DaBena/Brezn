import { describe, expect, test } from 'vitest'
import { nip19 } from './nostrPrimitives'
import {
  hasNoteDeepLinkMarker,
  parseNoteDeepLink,
  sanitizeRelayHints,
  stripNoteDeepLinkFromHref,
  noteShareUrl,
} from './noteDeepLink'

const EVENT_ID = 'a'.repeat(64)
const NOTE = nip19.noteEncode(EVENT_ID)
const NEVENT = nip19.neventEncode({ id: EVENT_ID, relays: ['wss://nos.lol', 'ws://bad.example'] })

describe('parseNoteDeepLink', () => {
  test('reads note and nevent query params', () => {
    expect(parseNoteDeepLink(`https://example.test/Brezn/?e=${NOTE}`, '/Brezn/')).toEqual({
      eventId: EVENT_ID,
      relays: [],
    })
    expect(parseNoteDeepLink(`https://example.test/Brezn/?note=${NEVENT}`, '/Brezn/')).toEqual({
      eventId: EVENT_ID,
      relays: ['wss://nos.lol'],
    })
  })

  test('reads hash and /e/ path tokens under the app base', () => {
    expect(parseNoteDeepLink(`https://example.test/Brezn/#${NOTE}`, '/Brezn/')?.eventId).toBe(
      EVENT_ID,
    )
    expect(parseNoteDeepLink(`https://example.test/Brezn/e/${NEVENT}`, '/Brezn/')?.eventId).toBe(
      EVENT_ID,
    )
    expect(parseNoteDeepLink(`https://example.test/e/${NOTE}`, '/')?.eventId).toBe(EVENT_ID)
  })

  test('reads a hex event id and ignores unrelated urls', () => {
    expect(parseNoteDeepLink(`https://example.test/?e=${EVENT_ID}`)?.eventId).toBe(EVENT_ID)
    expect(parseNoteDeepLink('https://example.test/Brezn/?utm_source=pwa', '/Brezn/')).toBeNull()
    expect(parseNoteDeepLink('https://example.test/Brezn/#feed', '/Brezn/')).toBeNull()
  })
})

describe('hasNoteDeepLinkMarker', () => {
  test('flags invalid note tokens so the app can show an error', () => {
    expect(hasNoteDeepLinkMarker('https://example.test/?e=not-a-note')).toBe(true)
    expect(hasNoteDeepLinkMarker('https://example.test/?utm_source=pwa')).toBe(false)
  })
})

describe('stripNoteDeepLinkFromHref', () => {
  test('removes note params and keeps other query values', () => {
    expect(
      stripNoteDeepLinkFromHref(`https://example.test/Brezn/?utm_source=pwa&e=${NOTE}`, '/Brezn/'),
    ).toBe('https://example.test/Brezn/?utm_source=pwa')
    expect(stripNoteDeepLinkFromHref(`https://example.test/Brezn/e/${NOTE}`, '/Brezn/')).toBe(
      'https://example.test/Brezn/',
    )
  })
})

describe('noteShareUrl', () => {
  test('builds a query link and keeps unrelated params', () => {
    expect(noteShareUrl(EVENT_ID, 'https://example.test/Brezn/?utm_source=pwa', '/Brezn/')).toBe(
      `https://example.test/Brezn/?utm_source=pwa&e=${EVENT_ID}`,
    )
  })
})

describe('sanitizeRelayHints', () => {
  test('keeps a short list of wss relays', () => {
    expect(
      sanitizeRelayHints([
        'wss://nos.lol/',
        'wss://nos.lol',
        'ws://insecure.example',
        'https://example.test',
        'wss://relay.damus.io',
      ]),
    ).toEqual(['wss://nos.lol', 'wss://relay.damus.io'])
  })
})
