import type { Event } from './nostrPrimitives'
import { firstNonEmptyTagValue } from './nostrUtils'

export type ProfileMetadata = {
  name?: string
  displayName?: string
  picture?: string
  about?: string
}

export type ProfileRecord = ProfileMetadata & {
  pubkey: string
  /** `created_at` of the kind-0 event this record came from. Used to ignore stale merges. */
  kind0CreatedAt?: number
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

/** Parse a kind-0 JSON body. Invalid JSON yields an empty object. */
export function parseKind0Profile(content: string): ProfileMetadata {
  try {
    const data = JSON.parse(content) as Record<string, unknown>
    if (data == null || typeof data !== 'object' || Array.isArray(data)) return {}
    return {
      name: trimmedString(data.name),
      displayName: trimmedString(data.display_name),
      picture: trimmedString(data.picture),
      about: trimmedString(data.about),
    }
  } catch {
    return {}
  }
}

/** Raw kind-0 object for merge-on-write. Invalid JSON yields null. */
export function parseKind0Object(content: string): Record<string, unknown> | null {
  try {
    const data = JSON.parse(content) as unknown
    if (data == null || typeof data !== 'object' || Array.isArray(data)) return null
    return { ...(data as Record<string, unknown>) }
  } catch {
    return null
  }
}

export function profileHasDisplayFields(profile: ProfileMetadata | undefined): boolean {
  if (!profile) return false
  return Boolean(profile.name || profile.displayName || profile.picture || profile.about)
}

export function profileFromKind0(
  pubkey: string,
  content: string,
  createdAt: number,
): ProfileRecord {
  return {
    pubkey,
    ...parseKind0Profile(content),
    kind0CreatedAt: createdAt,
  }
}

/**
 * Keep the newer kind-0. Equal timestamps keep `incoming` so a live relay event
 * can replace a cache row of the same age. Older incoming is ignored.
 */
export function pickNewerProfile(
  current: ProfileRecord | undefined,
  incoming: ProfileRecord,
): ProfileRecord {
  if (!current) return incoming
  const currentAt = current.kind0CreatedAt ?? 0
  const incomingAt = incoming.kind0CreatedAt ?? 0
  if (incomingAt < currentAt) return current
  return incoming
}

/** Warm-start merge: newer kind-0 wins; equal or unknown timestamps fill gaps from fallback. */
export function mergeProfileRecords(
  preferred: ProfileRecord | undefined,
  fallback: ProfileRecord | undefined,
): ProfileRecord | undefined {
  if (!preferred) return fallback
  if (!fallback) return preferred
  const preferredAt = preferred.kind0CreatedAt ?? 0
  const fallbackAt = fallback.kind0CreatedAt ?? 0
  if (preferredAt > fallbackAt) return preferred
  if (fallbackAt > preferredAt) return fallback
  return {
    pubkey: preferred.pubkey,
    name: preferred.name ?? fallback.name,
    displayName: preferred.displayName ?? fallback.displayName,
    picture: preferred.picture ?? fallback.picture,
    about: preferred.about ?? fallback.about,
    kind0CreatedAt: preferred.kind0CreatedAt ?? fallback.kind0CreatedAt,
  }
}

/** bitchat / glub.chat nickname on a note. Empty tags are ignored. */
export function nicknameFromEvent(evt: Pick<Event, 'tags'>): string | undefined {
  return firstNonEmptyTagValue(evt, 'n')
}

/** Kind-0 label: richer `display_name`, otherwise `name`. */
export function profileLabel(profile: ProfileMetadata | undefined): string | undefined {
  return trimmedString(profile?.displayName) ?? trimmedString(profile?.name)
}

/**
 * Label for a post card. The event nickname wins so geohash clients without
 * kind 0 still show a name; otherwise the kind-0 label is used.
 */
export function resolvePostDisplayName(params: {
  profile?: ProfileMetadata
  event?: Pick<Event, 'tags'>
  nickname?: string
}): string | null {
  const nick =
    trimmedString(params.nickname) ?? (params.event ? nicknameFromEvent(params.event) : undefined)
  if (nick) return nick
  return profileLabel(params.profile) ?? null
}

/**
 * Label for a profile header. Kind 0 wins; if the author has no profile,
 * the newest note nickname is the fallback.
 */
export function resolveProfileDisplayName(params: {
  profile?: ProfileMetadata
  events?: Array<Pick<Event, 'tags' | 'created_at'>>
}): string | null {
  const fromProfile = profileLabel(params.profile)
  if (fromProfile) return fromProfile
  const events = params.events ?? []
  let best: { createdAt: number; nick: string } | null = null
  for (const evt of events) {
    const nick = nicknameFromEvent(evt)
    if (!nick) continue
    if (!best || evt.created_at > best.createdAt) best = { createdAt: evt.created_at, nick }
  }
  return best?.nick ?? null
}

export type ProfilePatch = {
  name?: string
  displayName?: string
  picture?: string
  about?: string
}

/**
 * Apply a Brezn profile edit onto the previous kind-0 object.
 * Unknown fields stay. Empty patch values clear that field.
 */
export function applyProfilePatch(
  previous: Record<string, unknown> | null,
  patch: ProfilePatch,
): Record<string, unknown> {
  const next: Record<string, unknown> = previous ? { ...previous } : {}
  const write = (key: string, value: string | undefined) => {
    if (value === undefined) return
    const trimmed = value.trim()
    if (trimmed) next[key] = trimmed
    else delete next[key]
  }
  write('name', patch.name)
  write('display_name', patch.displayName)
  write('picture', patch.picture)
  write('about', patch.about)
  return next
}
