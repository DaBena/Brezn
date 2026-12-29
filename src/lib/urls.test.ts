import { describe, expect, test } from 'vitest'
import {
  collectImetaMediaUrls,
  extractLinks,
  extractUrls,
  isLikelyImageUrl,
  isLikelyVideoUrl,
  isSafeUrl,
  profilePictureImageSrc,
  sanitizeProfilePictureUrl,
  uniqueUrls,
} from './urls'

describe('sanitizeProfilePictureUrl', () => {
  test('keeps http and https links, and only embeds https', () => {
    expect(sanitizeProfilePictureUrl('https://cdn.example/a.png')).toBe('https://cdn.example/a.png')
    expect(sanitizeProfilePictureUrl(' http://cdn.example/a.png ')).toBe('http://cdn.example/a.png')
    expect(profilePictureImageSrc('https://cdn.example/a.png')).toBe('https://cdn.example/a.png')
    expect(profilePictureImageSrc('http://cdn.example/a.png')).toBeNull()
  })

  test('drops javascript and data unless the settings preview allows data', () => {
    expect(sanitizeProfilePictureUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeProfilePictureUrl('data:image/gif;base64,R0lGODlh')).toBeNull()
    expect(sanitizeProfilePictureUrl('data:image/gif;base64,R0lGODlh', { allowData: true })).toBe(
      'data:image/gif;base64,R0lGODlh',
    )
  })
})

describe('extractUrls', () => {
  test('extracts http/https urls and trims trailing punctuation', () => {
    const text =
      "See https://example.com/a.png, then (https://foo.bar/x.jpg). End: https://x.y/z?q=1. And don't take https://a/b.png)."
    const urls = extractUrls(text).map((x) => x.url)
    expect(urls).toEqual([
      'https://example.com/a.png',
      'https://foo.bar/x.jpg',
      'https://x.y/z?q=1',
      'https://a/b.png',
    ])
  })

  test('returns empty for no urls', () => {
    expect(extractUrls('hello world')).toEqual([])
  })
})

describe('uniqueUrls', () => {
  test('dedupes and preserves order', () => {
    expect(uniqueUrls([' a ', 'b', 'a', '', 'b '])).toEqual(['a', 'b'])
  })
})

describe('extractLinks', () => {
  test('extracts http/https urls', () => {
    const links = extractLinks('go to https://example.com/x?q=1 now')
    expect(links.map((l) => l.href)).toEqual(['https://example.com/x?q=1'])
    expect(links.map((l) => l.display)).toEqual(['https://example.com/x?q=1'])
  })

  test('extracts nostr:nprofile and maps to njump.me', () => {
    const text =
      'Profile: nostr:nprofile1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq. done'
    const links = extractLinks(text)
    expect(links).toHaveLength(1)
    expect(links[0]!.display).toBe(
      'nostr:nprofile1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
    )
    expect(links[0]!.href).toBe(
      'https://njump.me/nprofile1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
    )
  })

  test('extracts bare nprofile and maps to njump.me', () => {
    const text = 'nprofile1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq!'
    const links = extractLinks(text)
    expect(links).toHaveLength(1)
    expect(links[0]!.display).toBe(
      'nprofile1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
    )
    expect(links[0]!.href).toBe(
      'https://njump.me/nprofile1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
    )
  })
})

describe('isLikelyImageUrl', () => {
  test('detects common image extensions', () => {
    expect(isLikelyImageUrl('https://example.com/a.png')).toBe(true)
    expect(isLikelyImageUrl('http://example.com/a.png')).toBe(false)
    expect(isLikelyImageUrl('https://example.com/a.JPG')).toBe(true)
    expect(isLikelyImageUrl('https://example.com/a.jpeg?x=1')).toBe(true)
    expect(isLikelyImageUrl('https://example.com/a.svg#frag')).toBe(true)
  })

  test('rejects non-image urls', () => {
    expect(isLikelyImageUrl('https://example.com/a.txt')).toBe(false)
    expect(isLikelyImageUrl('not-a-url')).toBe(false)
  })
})

describe('isLikelyVideoUrl', () => {
  test('detects common video extensions', () => {
    expect(isLikelyVideoUrl('https://example.com/a.mp4')).toBe(true)
    expect(isLikelyVideoUrl('http://example.com/a.mp4')).toBe(false)
    expect(isLikelyVideoUrl('https://example.com/a.WEBM')).toBe(true)
    expect(isLikelyVideoUrl('https://example.com/a.mov?x=1')).toBe(true)
    expect(isLikelyVideoUrl('https://example.com/a.m4v#frag')).toBe(true)
  })

  test('rejects non-video urls', () => {
    expect(isLikelyVideoUrl('https://example.com/a.png')).toBe(false)
    expect(isLikelyVideoUrl('https://video.bsky.app/watch/did:plc:abc/bafy/playlist.m3u8')).toBe(
      false,
    )
    expect(isLikelyVideoUrl('https://bsky.app/profile/someone/post/abc')).toBe(false)
    expect(isLikelyVideoUrl('not-a-url')).toBe(false)
  })
})

describe('isSafeUrl', () => {
  test('allows https and Nostr identifiers', () => {
    expect(isSafeUrl('https://example.com/a')).toBe(true)
    expect(isSafeUrl('http://example.com/a')).toBe(false)
    expect(
      isSafeUrl('nostr:npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'),
    ).toBe(true)
  })

  test('rejects javascript, data, and empty values', () => {
    expect(isSafeUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeUrl('data:text/html,hi')).toBe(false)
    expect(isSafeUrl('')).toBe(false)
    expect(isSafeUrl('not a url')).toBe(false)
  })
})

describe('collectImetaMediaUrls', () => {
  test('collects https image and video urls from imeta tags', () => {
    expect(
      collectImetaMediaUrls([
        ['imeta', 'url https://cdn.example/a', 'm image/jpeg'],
        ['imeta', 'url https://cdn.example/b', 'm video/mp4'],
        ['imeta', 'url http://cdn.example/c', 'm image/png'],
        ['imeta', 'url https://cdn.example/play.m3u8', 'm video/mp4'],
      ]),
    ).toEqual({
      imageUrls: ['https://cdn.example/a'],
      videoUrls: ['https://cdn.example/b'],
    })
  })
})
