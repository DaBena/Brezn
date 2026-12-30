import { extractUrls } from './urls'
import NDK from '@nostr-dev-kit/ndk'
import { NDKEvent, NDKPrivateKeySigner } from '@nostr-dev-kit/ndk'

export type UploadResult = { url: string }

// Default NIP-96 server base URL (app will discover the actual upload URL via /.well-known/nostr/nip96.json).
export const DEFAULT_NIP96_SERVER = 'https://nostrcheck.me'

function firstStringUrlInObject(x: unknown): string | null {
  if (!x) return null
  if (typeof x === 'string') {
    const trimmed = x.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return isAllowedUploadResultUrl(trimmed) ? trimmed : null
    }
    // Sometimes APIs return a string containing a URL (e.g. "ok: https://...").
    const urls = extractUrls(trimmed)
      .map((u) => u.url)
      .filter(isAllowedUploadResultUrl)
    return urls[0] ?? null
  }
  if (Array.isArray(x)) {
    for (const v of x) {
      const got = firstStringUrlInObject(v)
      if (got) return got
    }
    return null
  }
  if (typeof x === 'object') {
    const obj = x as Record<string, unknown>
    // Common keys.
    for (const key of [
      'url',
      'URL',
      'link',
      'download_url',
      'downloadUrl',
      'file',
      'location',
      'tags',
      // NIP-96 often returns a NIP-94 event with a ["url", "..."] tag.
      'nip94_event',
      'nip94Event',
      'nip94',
    ]) {
      const got = firstStringUrlInObject(obj[key])
      if (got) return got
    }
    // NIP-96 servers often wrap results in `data`.
    if ('data' in obj) {
      const got = firstStringUrlInObject(obj.data)
      if (got) return got
    }
  }
  return null
}

export function extractUrlFromUploadResponse(body: unknown): string | null {
  return firstStringUrlInObject(body)
}

type Nip96Discovery = {
  api_url?: string
  download_url?: string
  supported_nips?: unknown
  plans?: Record<string, { is_nip98_required?: boolean }>
}

function toBase64(text: string): string {
  // Browser + Node.
  if (typeof btoa === 'function') return btoa(text)
  // Node fallback (avoid hard dependency on Buffer types in the app tsconfig).
  const BufferCtor = (
    globalThis as unknown as {
      Buffer?: { from: (input: string, enc: string) => { toString: (enc: string) => string } }
    }
  ).Buffer
  if (BufferCtor) return BufferCtor.from(text, 'utf8').toString('base64')
  throw new Error('Base64 encoding not available in this environment.')
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}

/** Upload results become public post URLs. https, or http only on loopback. */
function isAllowedUploadResultUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    const protocol = parsed.protocol.toLowerCase()
    if (protocol === 'https:') return true
    return protocol === 'http:' && isLoopbackHost(parsed.hostname)
  } catch {
    return false
  }
}

function normalizeHttpUrl(input: string): URL {
  const trimmed = input.trim()
  if (!trimmed) throw new Error('Media upload endpoint is not configured.')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Media upload endpoint must use https://')
  }
  const protocol = parsed.protocol.toLowerCase()
  if (protocol === 'https:') return parsed
  if (protocol === 'http:' && isLoopbackHost(parsed.hostname)) return parsed
  throw new Error('Media upload endpoint must use https://')
}

export function toNip96WellKnownUrl(serverBase: string): string {
  const u = normalizeHttpUrl(serverBase)
  // Ensure we ignore any path and always go to origin.
  return `${u.origin}/.well-known/nostr/nip96.json`
}

function hostnameWithoutTrailingDot(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, '')
}

function isIpHostname(hostname: string): boolean {
  const host = hostnameWithoutTrailingDot(hostname).replace(/^\[|\]$/g, '')
  if (host.includes(':')) return true
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
}

/** Configured host, or a subdomain of it. Blocks discovery redirects to unrelated origins. */
function isAllowedDiscoveryApiHost(apiHost: string, configuredHost: string): boolean {
  const api = hostnameWithoutTrailingDot(apiHost)
  const configured = hostnameWithoutTrailingDot(configuredHost)
  if (!api || !configured) return false
  if (api === configured) return true
  if (isLoopbackHost(api) || isLoopbackHost(configured)) return false
  if (isIpHostname(api) || isIpHostname(configured)) return false
  return api.endsWith(`.${configured}`)
}

/** Discovery may send the file to the configured host or a subdomain such as a CDN. */
function allowedDiscoveryApiUrl(apiUrl: unknown, origin: string): string {
  const raw = typeof apiUrl === 'string' ? apiUrl.trim() : ''
  if (!raw || !/^https?:\/\//i.test(raw)) throw new Error('NIP-96 discovery returned no api_url.')
  const api = normalizeHttpUrl(raw)
  const configured = new URL(origin)
  if (api.origin === configured.origin) return api.toString()
  if (
    api.protocol === configured.protocol &&
    api.port === configured.port &&
    isAllowedDiscoveryApiHost(api.hostname, configured.hostname)
  ) {
    return api.toString()
  }
  throw new Error('NIP-96 api_url must use the same server as the configured upload host.')
}

export async function discoverNip96(
  serverBase: string,
  opts?: { signal?: AbortSignal },
): Promise<{
  apiUrl: string
  requiresNip98: boolean
  raw: Nip96Discovery
}> {
  const origin = normalizeHttpUrl(serverBase).origin
  const wellKnown = toNip96WellKnownUrl(serverBase)
  const res = await fetch(wellKnown, { method: 'GET', signal: opts?.signal })
  const payload = (await res.json().catch(() => null)) as unknown
  if (!res.ok || !payload || typeof payload !== 'object') {
    throw new Error(`NIP-96 discovery failed (${res.status}).`)
  }

  const data = payload as Nip96Discovery
  const apiUrl = allowedDiscoveryApiUrl(data.api_url, origin)

  const plans = data.plans && typeof data.plans === 'object' ? Object.values(data.plans) : []
  const requiresNip98 = plans.some((p) => Boolean(p?.is_nip98_required))
  return { apiUrl, requiresNip98, raw: data }
}

export async function createNip98AuthHeader(opts: {
  url: string
  method: string
  skHex?: string
}): Promise<string> {
  // NIP-98: Authorization: Nostr <base64(JSON(event))>
  // We intentionally omit the optional "payload" tag because for multipart bodies
  // browsers generate the boundary internally, making stable hashing impractical here.
  const ndk = new NDK({
    filterValidationMode: 'fix',
    aiGuardrails: false,
    enableOutboxModel: false,
    autoConnectUserRelays: false,
  }) // Sign-only instance; no relay discovery/outbox.
  const trimmed = opts.skHex?.trim() ?? ''
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    throw new Error('NIP-98 auth requires the account secret key.')
  }
  ndk.signer = new NDKPrivateKeySigner(trimmed, ndk)
  const ev = new NDKEvent(ndk)
  ev.kind = 27235
  ev.created_at = nowSec()
  ev.content = ''
  ev.tags = [
    ['u', opts.url],
    ['method', opts.method.toUpperCase()],
  ]
  await ev.sign(ndk.signer, { skipContentTagging: true })
  return `Nostr ${toBase64(JSON.stringify(ev.rawEvent()))}`
}

async function resolveUploadEndpoint(
  input: string,
  opts?: { signal?: AbortSignal },
): Promise<{ url: string; requiresNip98: boolean }> {
  const u = normalizeHttpUrl(input)

  // Allow user to paste the well-known URL directly.
  const normalizedPath = u.pathname.replace(/\/+$/, '')
  const isWellKnown = normalizedPath === '/.well-known/nostr/nip96.json'
  if (isWellKnown) {
    const res = await fetch(u.toString(), { method: 'GET', signal: opts?.signal })
    const payload = (await res.json().catch(() => null)) as unknown
    if (!res.ok || !payload || typeof payload !== 'object') {
      throw new Error(`NIP-96 discovery failed (${res.status}).`)
    }
    const data = payload as Nip96Discovery
    const apiUrl = allowedDiscoveryApiUrl(data.api_url, u.origin)
    const plans = data.plans && typeof data.plans === 'object' ? Object.values(data.plans) : []
    const requiresNip98 = plans.some((p) => Boolean(p?.is_nip98_required))
    return { url: apiUrl, requiresNip98 }
  }

  // If only a server base is provided, use discovery.
  const path = u.pathname.replace(/\/+$/, '')
  if (path === '' || path === '/') {
    const { apiUrl, requiresNip98 } = await discoverNip96(u.origin, { signal: opts?.signal })
    return { url: apiUrl, requiresNip98 }
  }

  // Otherwise treat as a direct upload endpoint.
  return { url: u.toString(), requiresNip98: false }
}

export type MediaUploadProbeResult = {
  ok: boolean
  rttMs?: number
  error?: string
  apiUrl?: string
}

function isReachableProbeStatus(status: number): boolean {
  if (status >= 200 && status < 400) return true
  if (status === 401 || status === 403 || status === 405) return true
  return false
}

async function probeHttpUrl(url: string, signal?: AbortSignal): Promise<void> {
  let res: Response
  try {
    res = await fetch(url, { method: 'HEAD', signal })
  } catch {
    res = await fetch(url, { method: 'GET', signal })
  }
  if (isReachableProbeStatus(res.status)) return

  if (res.status === 404 || res.status >= 500) {
    try {
      const getRes = await fetch(url, { method: 'GET', signal })
      if (isReachableProbeStatus(getRes.status)) return
      throw new Error(`HTTP ${getRes.status}`)
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('HTTP ')) throw e
      throw new Error(`HTTP ${res.status}`)
    }
  }

  throw new Error(`HTTP ${res.status}`)
}

/** Settings probe: NIP-96 discovery and/or HTTP reachability (no file upload). */
export async function probeMediaUploadEndpoint(
  input: string,
  opts?: { signal?: AbortSignal },
): Promise<MediaUploadProbeResult> {
  const started =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()
  const trimmed = input.trim()
  if (!trimmed) return { ok: false, error: 'Not configured' }

  try {
    const resolved = await resolveUploadEndpoint(trimmed, { signal: opts?.signal })
    const u = normalizeHttpUrl(trimmed)
    const path = u.pathname.replace(/\/+$/, '')
    const isWellKnown = path === '/.well-known/nostr/nip96.json'
    const isBase = path === '' || path === '/'
    if (!isWellKnown && !isBase) {
      await probeHttpUrl(resolved.url, opts?.signal)
    }
    const ended =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()
    return {
      ok: true,
      rttMs: Math.max(0, Math.round(ended - started)),
      apiUrl: resolved.url,
    }
  } catch (e) {
    const msg = e instanceof Error ? (e.name === 'AbortError' ? 'Timeout' : e.message) : String(e)
    return { ok: false, error: msg }
  }
}

/**
 * Compresses and resizes an image file to reduce file size.
 * @param file Original image file
 * @param maxWidth Maximum width in pixels (default: 1920)
 * @param maxHeight Maximum height in pixels (default: 1920)
 * @param quality JPEG quality 0-1 (default: 0.85)
 * @returns Compressed File object
 */
export async function compressImage(
  file: File,
  maxWidth = 1920,
  maxHeight = 1920,
  quality = 0.85,
): Promise<File> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => {
      const img = new Image()
      img.onload = () => {
        // Calculate new dimensions while maintaining aspect ratio
        let width = img.width
        let height = img.height

        if (width > maxWidth || height > maxHeight) {
          const ratio = Math.min(maxWidth / width, maxHeight / height)
          width = Math.round(width * ratio)
          height = Math.round(height * ratio)
        }

        // Create canvas and draw resized image
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('Canvas context not available'))
          return
        }

        ctx.drawImage(img, 0, 0, width, height)

        // Convert to blob and then to File
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Failed to compress image'))
              return
            }
            // Keep original filename but change extension to .jpg for better compression
            const fileName = file.name.replace(/\.[^.]+$/, '') + '.jpg'
            const compressedFile = new File([blob], fileName, {
              type: 'image/jpeg',
              lastModified: Date.now(),
            })
            resolve(compressedFile)
          },
          'image/jpeg',
          quality,
        )
      }
      img.onerror = () => reject(new Error('Failed to load image'))
      img.src = e.target?.result as string
    }
    reader.onerror = () => reject(new Error('Failed to read file'))
    reader.readAsDataURL(file)
  })
}

export async function uploadMediaFile(opts: {
  endpoint: string
  file: File
  signal?: AbortSignal
  nip98?: { skHex?: string }
}): Promise<UploadResult> {
  const resolved = await resolveUploadEndpoint(opts.endpoint, { signal: opts.signal })

  const fd = new FormData()
  fd.set('file', opts.file)

  async function postUpload(authHeader?: string): Promise<{ res: Response; payload: unknown }> {
    const headers: Record<string, string> = {}
    if (authHeader) headers.authorization = authHeader
    const res = await fetch(resolved.url, {
      method: 'POST',
      body: fd,
      signal: opts.signal,
      headers,
    })
    const ct = res.headers.get('content-type') ?? ''
    const payload: unknown = ct.includes('application/json')
      ? await res.json().catch(() => null)
      : await res.text().catch(() => '')
    return { res, payload }
  }

  const initialAuth = resolved.requiresNip98
    ? await createNip98AuthHeader({ url: resolved.url, method: 'POST', skHex: opts.nip98?.skHex })
    : undefined

  let { res, payload } = await postUpload(initialAuth)

  // If the user pasted a direct upload URL (no discovery), some servers require NIP-98 and return 401/403.
  if (!res.ok && !initialAuth && (res.status === 401 || res.status === 403)) {
    const retryAuth = await createNip98AuthHeader({
      url: resolved.url,
      method: 'POST',
      skHex: opts.nip98?.skHex,
    })
    ;({ res, payload } = await postUpload(retryAuth))
  }

  if (!res.ok) {
    const hint =
      typeof payload === 'string'
        ? payload.slice(0, 200)
        : payload && typeof payload === 'object'
          ? JSON.stringify(payload).slice(0, 200)
          : ''
    throw new Error(`Upload failed (${res.status}). ${hint}`.trim())
  }

  const url = extractUrlFromUploadResponse(payload)
  if (!url) throw new Error('Upload succeeded but no URL was found in the response.')
  return { url }
}
