import geohash from 'ngeohash'
import type { Event } from './nostrPrimitives'
import { getLongestGeohashTag } from './nostrUtils'

export const GEOHASH_LEN_MAX_UI = 5
/** Max length emitted as `g` tags when publishing (ngeohash supports up to ~12). */
export const GEOHASH_TAG_LEN_MAX = 12

/** Geohash base32 alphabet (no a, i, l, o). */
export const GEOHASH_BASE32_CHARS = '0123456789bcdefghjkmnpqrstuvwxyz' as const

const GEOHASH_CHAR_RE = /^[0-9b-hjkmnp-z]+$/

/** True when `value` is base32 geohash (optionally exact length). */
export function isValidGeohash(
  value: string,
  opts?: { exactLength?: number; maxLength?: number },
): boolean {
  const h = (value ?? '').trim().toLowerCase()
  if (!h || !GEOHASH_CHAR_RE.test(h)) return false
  const max = opts?.maxLength ?? GEOHASH_TAG_LEN_MAX
  if (h.length > max) return false
  if (opts?.exactLength != null && h.length !== opts.exactLength) return false
  return true
}

/** All 32 one-character geohash prefixes (global geotagged `#g` query). */
export const GEOHASH_BASE32_PREFIXES: readonly string[] = GEOHASH_BASE32_CHARS.split('')

/**
 * Optional per-post geohash for publish tags only (does not change saved viewer location).
 * Empty → use default geo5; invalid charset/length → invalid.
 */
export type PublishGeohashParse =
  { kind: 'default' } | { kind: 'override'; geohash: string } | { kind: 'invalid' }

export function parsePublishGeohashInput(raw: string): PublishGeohashParse {
  const h = (raw ?? '').trim().toLowerCase()
  if (!h) return { kind: 'default' }
  if (h.length > GEOHASH_TAG_LEN_MAX || !GEOHASH_CHAR_RE.test(h)) return { kind: 'invalid' }
  return { kind: 'override', geohash: h }
}

/**
 * Geographic point with latitude and longitude.
 */
export type GeoPoint = { lat: number; lon: number }

export const WORLD_MANUAL_PICK_MAP_CENTER: GeoPoint = { lat: 15, lon: 10 }
export const WORLD_MANUAL_PICK_MAP_ZOOM = 2

/**
 * Decodes a geohash string to its center point.
 * @param hash - Geohash string (1-12 characters)
 * @returns Center point of the geohash cell, or null if invalid
 */
export function decodeGeohashCenter(hash: string): GeoPoint | null {
  const h = (hash ?? '').trim()
  if (!h) return null
  try {
    const d = geohash.decode(h)
    if (!d || typeof d.latitude !== 'number' || typeof d.longitude !== 'number') return null
    if (!Number.isFinite(d.latitude) || !Number.isFinite(d.longitude)) return null
    return { lat: d.latitude, lon: d.longitude }
  } catch {
    return null
  }
}

/**
 * Calculates the great-circle distance between two geographic points.
 * Uses the Haversine formula.
 * @param a - First point
 * @param b - Second point
 * @returns Distance in kilometers
 */
export function haversineDistanceKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371 // Earth mean radius (km)
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const sinDLat = Math.sin(dLat / 2)
  const sinDLon = Math.sin(dLon / 2)
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon
  const c = 2 * Math.asin(Math.min(1, Math.sqrt(h)))
  return R * c
}

// Representative geohash per length (same grid, so cell size in degrees is identical for that length).
const REPRESENTATIVE_GEOHASH = 'eqcjqz'

const KM_PER_DEG_LAT = 111.32 // mean value for degree latitude to km

/**
 * Cell size in km for a given geohash length, derived from decode_bbox (exact grid).
 * @param len - Geohash length (1–6 supported)
 * @param centerLatDeg - Latitude for longitude-to-km conversion (default 0 = equator)
 */
function getCellSizeKm(len: number, centerLatDeg = 0): { wKm: number; hKm: number } | null {
  if (len < 1 || len > REPRESENTATIVE_GEOHASH.length) return null
  const hash = REPRESENTATIVE_GEOHASH.slice(0, len)
  const bounds = getGeohashBounds(hash)
  if (!bounds) return null
  const deltaLat = bounds.maxLat - bounds.minLat
  const deltaLon = bounds.maxLon - bounds.minLon
  const latRad = (centerLatDeg * Math.PI) / 180
  const kmPerDegLon = KM_PER_DEG_LAT * Math.max(0.01, Math.abs(Math.cos(latRad)))
  return {
    hKm: deltaLat * KM_PER_DEG_LAT,
    wKm: deltaLon * kmPerDegLon,
  }
}

/**
 * Formats a distance in kilometers as a human-readable string (no leading ~).
 * For very small distances (< 0.1km), shows the geohash cell size instead.
 * @param km - Distance in kilometers
 * @param geohashLength - Optional geohash length for cell size display
 * @returns Formatted string (e.g., "50 m", "2,5 km", "10 km")
 */
export function formatApproxDistance(km: number, geohashLength?: number): string {
  if (!Number.isFinite(km) || km < 0) return ''

  if (km < 0.1 && geohashLength != null) {
    const size = getCellSizeKm(geohashLength)
    if (size) {
      const cellKm = Math.max(size.wKm, size.hKm)
      if (cellKm >= 1) return `${Math.round(cellKm)} km`
      return `${(cellKm * 1000).toFixed(0)} m`
    }
  }

  if (km < 1) {
    const m = Math.max(0, Math.round((km * 1000) / 50) * 50)
    return `${m} m`
  }
  if (km < 10) {
    const v = Math.round(km * 10) / 10
    return `${v.toLocaleString('de-DE', { maximumFractionDigits: 1 })} km`
  }
  const v = Math.round(km)
  return `${v.toLocaleString('de-DE')} km`
}

/**
 * Initial bearing from `from` to `to` in degrees (0 = north, clockwise).
 * Returns null when points coincide (undefined direction).
 */
export function bearingDegrees(from: GeoPoint, to: GeoPoint): number | null {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const toDeg = (rad: number) => (rad * 180) / Math.PI
  const φ1 = toRad(from.lat)
  const φ2 = toRad(to.lat)
  const Δλ = toRad(to.lon - from.lon)
  const y = Math.sin(Δλ) * Math.cos(φ2)
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ)
  if (Math.abs(x) < 1e-15 && Math.abs(y) < 1e-15) return null
  const θ = toDeg(Math.atan2(y, x))
  return ((θ % 360) + 360) % 360
}

export type ApproxDistanceInfo = {
  /** Distance text without direction prefix, e.g. "2,3 km". */
  text: string
  /** Bearing from viewer to target (0 = north, clockwise), or null if undefined. */
  bearingDeg: number | null
  /** Longest geohash tag on the event. The in-app map draws this cell, not a point. */
  geohash: string
}

export function geohashApproxCellSizeKm(len: number): { wKm: number; hKm: number } | null {
  return getCellSizeKm(len)
}

/**
 * Encodes a geographic point to a geohash string.
 * @param p - Geographic point
 * @param len - Geohash length (1-12), default: 4
 * @returns Geohash string
 */
export function encodeGeohash(p: GeoPoint, len = 4): string {
  return geohash.encode(p.lat, p.lon, len)
}

/**
 * Generates all geohash prefixes for a given geohash.
 * All lengths from 1 to the actual length are generated for maximum discoverability.
 *
 * @param geohash - A geohash (at least 1 character, ideally 5 characters)
 * @returns Array of geohash prefixes from length 1 to the actual length
 *
 * @example
 * generateGeohashTags('u0m1x') // ['u', 'u0', 'u0m', 'u0m1', 'u0m1x']
 * generateGeohashTags('u0m')   // ['u', 'u0', 'u0m']
 */
export function generateGeohashTags(geohash: string): string[] {
  const hash = (geohash ?? '').trim().toLowerCase()
  if (!hash || hash.length < 1) return []

  const tags: string[] = []
  const max = Math.min(hash.length, GEOHASH_TAG_LEN_MAX)
  for (let len = 1; len <= max; len++) {
    tags.push(hash.slice(0, len))
  }

  return tags
}

/**
 * Hierarchical `#g` match: a tag hits a query cell when either string is a prefix of the other.
 * Relay filters are exact, so client-side keep/drop uses this instead.
 */
export function geohashValuesMatchQueryCells(
  geohashValues: readonly string[],
  cells: readonly string[],
): boolean {
  const cellsL = cells.map((c) => c.trim().toLowerCase()).filter(Boolean)
  if (!cellsL.length) return false
  const hashes = geohashValues.map((g) => g.trim().toLowerCase()).filter(Boolean)
  if (!hashes.length) return false
  for (const cell of cellsL) {
    for (const h of hashes) {
      if (h.startsWith(cell) || cell.startsWith(h)) return true
    }
  }
  return false
}

/** Mirrors `GeolocationPositionError` codes (1=denied, 2=unavailable, 3=timeout). */
export class GeolocationRequestFailedError extends Error {
  readonly geoCode: number
  constructor(geoCode: number, message: string) {
    super(message)
    this.name = 'GeolocationRequestFailedError'
    this.geoCode = geoCode
  }
}

/**
 * Gets the current browser location using the Geolocation API.
 * @param opts - Options for geolocation
 * @param opts.timeoutMs - Optional cap for how long the browser may wait (permission + acquiring a fix). If omitted, engine default applies — typically no tight artificial limit for slow Allow taps.
 * @param opts.maximumAgeMs - Optional; forwarded only when set (browser default if omitted).
 * @param opts.enableHighAccuracy - Optional high accuracy; forwarded only when true (browser default otherwise).
 * @returns Promise resolving to current location
 * @throws If geolocation is not available or user denies permission
 */
export async function getBrowserLocation(opts?: {
  timeoutMs?: number
  maximumAgeMs?: number
  enableHighAccuracy?: boolean
}): Promise<GeoPoint> {
  const positionOptions: PositionOptions = {}
  if (opts?.enableHighAccuracy === true) {
    positionOptions.enableHighAccuracy = true
  }
  if (opts?.timeoutMs != null) {
    positionOptions.timeout = opts.timeoutMs
  }
  if (opts?.maximumAgeMs != null) {
    positionOptions.maximumAge = opts.maximumAgeMs
  }

  return await new Promise<GeoPoint>((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('Geolocation not available.'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude })
      },
      (err: GeolocationPositionError) => {
        reject(
          new GeolocationRequestFailedError(err.code, err.message || 'Failed to get location.'),
        )
      },
      positionOptions,
    )
  })
}

/**
 * Approximate distance + bearing from viewer to an event's geohash cell center.
 * Uses the longest (most precise) geohash tag from the event.
 */
export function calculateApproxDistance(
  evt: Event,
  viewerPoint: GeoPoint | null,
): ApproxDistanceInfo | null {
  if (!viewerPoint) return null
  const g = getLongestGeohashTag(evt)
  if (!g) return null
  const p = decodeGeohashCenter(g)
  if (!p) return null
  const km = haversineDistanceKm(viewerPoint, p)
  const text = formatApproxDistance(km, g.length)
  const cell = g.trim().toLowerCase()
  if (!text || !cell || !GEOHASH_CHAR_RE.test(cell)) return null
  return {
    text,
    bearingDeg: bearingDegrees(viewerPoint, p),
    geohash: cell,
  }
}

/**
 * Exact bounding box of a geohash cell from the encoding (for map display).
 * Uses ngeohash decode_bbox: [minLat, minLon, maxLat, maxLon].
 * @param hash - Geohash string
 * @returns Bounding box with min/max lat/lon, or null if invalid
 */
export function getGeohashBounds(
  hash: string,
): { minLat: number; maxLat: number; minLon: number; maxLon: number } | null {
  const h = (hash ?? '').trim()
  if (!h) return null
  try {
    // ngeohash provides decode_bbox; @types/ngeohash does not declare it
    const bbox = (
      geohash as unknown as { decode_bbox: (s: string) => [number, number, number, number] }
    ).decode_bbox(h)
    if (!bbox || bbox.length !== 4) return null
    const [minLat, minLon, maxLat, maxLon] = bbox
    if (
      !Number.isFinite(minLat) ||
      !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) ||
      !Number.isFinite(maxLon)
    )
      return null
    return { minLat, maxLat, minLon, maxLon }
  } catch {
    return null
  }
}

/** Picker tiles stay at about one 5-character cell, so the tile host sees no finer location. */
export const PICK_MAP_MAX_ZOOM = 13
/** OSM tiles stop here; closer map zooms scale the same tiles. */
const OSM_TILE_MAX_ZOOM = 19
/** Lets a very small published cell still grow toward the 180px target. */
const CELL_VIEW_MAP_MAX_ZOOM = 22

function zoomForCellPixels(
  bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number },
  px: number,
): number {
  const midLat = (bounds.minLat + bounds.maxLat) / 2
  const latSpan = Math.max(bounds.maxLat - bounds.minLat, 1e-12)
  const lonSpan = Math.max(
    (bounds.maxLon - bounds.minLon) * Math.cos((midLat * Math.PI) / 180),
    1e-12,
  )
  const span = Math.min(latSpan, lonSpan)
  return Math.ceil(Math.log2((px * 360) / (span * 256)))
}

/** Long cells: tiles at least ~48px, map view ~180px so the rectangle stays visible. */
export function cellViewZoomLimits(hash: string): { mapMaxZoom: number; tileMaxZoom: number } {
  const h = (hash ?? '').trim()
  const bounds = getGeohashBounds(h)
  if (!bounds || h.length <= 5) {
    return { mapMaxZoom: PICK_MAP_MAX_ZOOM, tileMaxZoom: PICK_MAP_MAX_ZOOM }
  }
  const tileMaxZoom = Math.min(
    OSM_TILE_MAX_ZOOM,
    Math.max(PICK_MAP_MAX_ZOOM, zoomForCellPixels(bounds, 48)),
  )
  const mapMaxZoom = Math.min(
    CELL_VIEW_MAP_MAX_ZOOM,
    Math.max(tileMaxZoom, zoomForCellPixels(bounds, 180)),
  )
  return { mapMaxZoom, tileMaxZoom }
}

/**
 * Gets the appropriate zoom level for displaying a geohash on a map.
 * @param hash - Geohash string
 * @returns Zoom level (typically 1-18)
 */
function getGeohashZoomLevel(hash: string): number {
  const len = hash.length
  // Longer geohashes = smaller cells = higher zoom
  if (len <= 2) return 3
  if (len === 3) return 6
  if (len === 4) return 9
  if (len === 5) return 12
  if (len >= 6) return 15
  return 10
}

/**
 * Params for centering a map on a geohash cell (center, bounds, zoom).
 * @returns Object or null if geohash invalid
 */
export function getGeohashMapParams(hash: string): {
  center: GeoPoint
  bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number }
  zoom: number
} | null {
  const center = decodeGeohashCenter(hash)
  const bounds = getGeohashBounds(hash)
  const zoom = getGeohashZoomLevel(hash)
  if (!center || !bounds) return null
  return { center, bounds, zoom }
}
