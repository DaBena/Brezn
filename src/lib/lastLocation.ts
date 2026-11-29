import { LAST_LOCATION_KEY } from './constants'
import { GEOHASH_LEN_MAX_UI, isValidGeohash } from './geo'
import { loadJsonSync, saveJsonSync } from './storage'

/**
 * Returns the saved 5-digit geohash if valid, otherwise null.
 */
export function getSavedGeo5(): string | null {
  const v = loadJsonSync<string | null>(LAST_LOCATION_KEY, null)
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  if (!isValidGeohash(s, { exactLength: GEOHASH_LEN_MAX_UI })) return null
  return s
}

/**
 * Persists the 5-digit geohash as the last location.
 */
export function setSavedGeo5(geo5: string): void {
  const s = geo5.trim().toLowerCase()
  if (!isValidGeohash(s, { exactLength: GEOHASH_LEN_MAX_UI })) return
  saveJsonSync(LAST_LOCATION_KEY, s)
}
