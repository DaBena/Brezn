import { nip19 } from './nostrPrimitives'

export type NoteDeepLink = {
  eventId: string
  relays: string[]
}

const NOTE_QUERY_KEYS = ['e', 'note'] as const
const HEX_ID_RE = /^[0-9a-f]{64}$/i
const RELAY_HINT_MAX = 5

function normalizeBasePath(basePath: string): string {
  if (!basePath || basePath === '/') return '/'
  const withLeading = basePath.startsWith('/') ? basePath : `/${basePath}`
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`
}

function pathAfterBase(pathname: string, basePath: string): string {
  const base = normalizeBasePath(basePath)
  const path = pathname || '/'
  if (base === '/') return path.startsWith('/') ? path : `/${path}`
  if (path === base.slice(0, -1) || path === base) return '/'
  if (path.startsWith(base)) return `/${path.slice(base.length)}`
  return path
}

function decodeNoteToken(raw: string): NoteDeepLink | null {
  let token = raw.trim()
  if (!token) return null
  try {
    token = decodeURIComponent(token)
  } catch {
    // Keep the raw token when it is not URI-encoded.
  }
  if (token.toLowerCase().startsWith('nostr:')) token = token.slice('nostr:'.length)
  if (HEX_ID_RE.test(token)) return { eventId: token.toLowerCase(), relays: [] }

  try {
    const decoded = nip19.decode(token)
    if (
      decoded.type === 'note' &&
      typeof decoded.data === 'string' &&
      HEX_ID_RE.test(decoded.data)
    ) {
      return { eventId: decoded.data.toLowerCase(), relays: [] }
    }
    if (decoded.type === 'nevent' && decoded.data && typeof decoded.data.id === 'string') {
      const id = decoded.data.id.toLowerCase()
      if (!HEX_ID_RE.test(id)) return null
      return { eventId: id, relays: sanitizeRelayHints(decoded.data.relays) }
    }
  } catch {
    return null
  }
  return null
}

function looksLikeNoteToken(raw: string): boolean {
  let token = raw.trim()
  if (!token) return false
  try {
    token = decodeURIComponent(token)
  } catch {
    // Keep the raw token when it is not URI-encoded.
  }
  if (token.toLowerCase().startsWith('nostr:')) token = token.slice('nostr:'.length)
  const lower = token.toLowerCase()
  return HEX_ID_RE.test(token) || lower.startsWith('note1') || lower.startsWith('nevent1')
}

/** Keep only `wss://` relay hints from a shared `nevent`. */
export function sanitizeRelayHints(relays: unknown): string[] {
  if (!Array.isArray(relays)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of relays) {
    if (typeof item !== 'string') continue
    try {
      const url = new URL(item.trim())
      if (url.protocol !== 'wss:') continue
      url.username = ''
      url.password = ''
      url.hash = ''
      url.search = ''
      const href = url.toString().replace(/\/+$/, '')
      const key = href.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(href)
      if (out.length >= RELAY_HINT_MAX) break
    } catch {
      // Ignore malformed relay hints.
    }
  }
  return out
}

function tokenFromPath(pathname: string, basePath: string): string | null {
  const rest = pathAfterBase(pathname, basePath).replace(/\/+$/, '')
  const match = rest.match(/^\/e\/([^/]+)$/i)
  return match?.[1] ?? null
}

function tokenFromHash(hash: string): string | null {
  const value = hash.replace(/^#/, '').trim()
  if (!value) return null
  const lower = value.toLowerCase()
  if (lower.startsWith('e=')) return value.slice(2)
  if (lower.startsWith('note=')) return value.slice(5)
  return value
}

function queryToken(url: URL): string | null {
  for (const key of NOTE_QUERY_KEYS) {
    const value = url.searchParams.get(key)
    if (value?.trim()) return value
  }
  return null
}

/** Read a note/nevent id from query, hash, or `/e/<bech32>` path. */
export function parseNoteDeepLink(href: string, basePath = '/'): NoteDeepLink | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }

  const fromQuery = queryToken(url)
  if (fromQuery) return decodeNoteToken(fromQuery)

  const fromHash = tokenFromHash(url.hash)
  if (fromHash && looksLikeNoteToken(fromHash)) return decodeNoteToken(fromHash)

  const fromPath = tokenFromPath(url.pathname, basePath)
  if (fromPath) return decodeNoteToken(fromPath)

  return null
}

/** True when the URL tries to open a note, including invalid tokens. */
export function hasNoteDeepLinkMarker(href: string, basePath = '/'): boolean {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return false
  }
  if (queryToken(url)) return true
  const fromHash = tokenFromHash(url.hash)
  if (fromHash && looksLikeNoteToken(fromHash)) return true
  return tokenFromPath(url.pathname, basePath) !== null
}

/** Drop note deep-link bits and keep unrelated query params such as `utm_source`. */
export function stripNoteDeepLinkFromHref(href: string, basePath = '/'): string {
  const url = new URL(href)
  for (const key of NOTE_QUERY_KEYS) url.searchParams.delete(key)

  const fromHash = tokenFromHash(url.hash)
  if (fromHash && looksLikeNoteToken(fromHash)) url.hash = ''

  if (tokenFromPath(url.pathname, basePath)) {
    url.pathname = normalizeBasePath(basePath)
  }

  return url.toString()
}

/** Shareable note URL on the current app origin, keeping unrelated query params. */
export function noteShareUrl(eventId: string, href: string, basePath = '/'): string {
  const url = new URL(stripNoteDeepLinkFromHref(href, basePath))
  url.searchParams.set('e', eventId.toLowerCase())
  return url.toString()
}
