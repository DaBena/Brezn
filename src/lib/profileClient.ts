import type { Event, Filter } from './nostrPrimitives'
import { applyProfilePatch, parseKind0Object, parseKind0Profile } from './profileMeta'
import { GET_MY_PROFILE_FETCH_TIMEOUT_MS } from './constants'
import { runOnEoseUnlessClosed } from './relayEose'

type SubscribeFn = (
  filter: Filter,
  opts: {
    onevent: (evt: Event) => void
    oneose?: () => void
    onclose?: (reasons: string[]) => void
    immediate?: boolean
  },
) => () => void

export type ProfileClientDeps = {
  ensureIdentity: () => { pubkey: string }
  subscribe: SubscribeFn
  publish: (event: Pick<Event, 'kind' | 'content' | 'tags'>) => Promise<string>
  nowSec: () => number
}

type MyProfileFetch = {
  event: Event | null
  /** True when relays finished with EOSE and stayed open. False on timeout or relay close. */
  complete: boolean
}

type OwnKind0Snapshot = {
  object: Record<string, unknown> | null
  createdAt: number
  complete: boolean
  hadEvent: boolean
  invalidJson: boolean
}

/** Own kind-0 fetch and write. Timeout must not wipe extras; writes stay serialized. */
export function createProfileClient(deps: ProfileClientDeps) {
  let profileWriteChain: Promise<void> = Promise.resolve()
  let lastPublishedKind0: {
    pubkey: string
    createdAt: number
    object: Record<string, unknown>
  } | null = null

  async function fetchMyProfileEvent(): Promise<MyProfileFetch> {
    const { pubkey } = deps.ensureIdentity()

    return new Promise((resolve) => {
      let settled = false
      let best: Event | null = null
      let unsubOnce: (() => void) | null = null

      const cleanup = () => {
        clearTimeout(timeoutTimer)
        unsubOnce?.()
        unsubOnce = null
      }

      const finishOk = (complete: boolean) => {
        if (settled) return
        settled = true
        cleanup()
        resolve({ event: best, complete })
      }

      const timeoutTimer = setTimeout(() => {
        finishOk(false)
      }, GET_MY_PROFILE_FETCH_TIMEOUT_MS)

      const closer = deps.subscribe(
        { kinds: [0], authors: [pubkey], limit: 50 },
        {
          immediate: true,
          onevent: (evt) => {
            if (evt.kind !== 0 || evt.pubkey !== pubkey) return
            if (!best || evt.created_at > best.created_at) best = evt
          },
          oneose: () => {
            runOnEoseUnlessClosed(
              () => settled,
              () => finishOk(true),
            )
          },
          onclose: () => {
            if (best) finishOk(true)
            else finishOk(false)
          },
        },
      )
      unsubOnce = closer
      if (settled) closer()
    })
  }

  async function loadOwnKind0(): Promise<OwnKind0Snapshot> {
    const { pubkey } = deps.ensureIdentity()
    const fetched = await fetchMyProfileEvent()
    let object: Record<string, unknown> | null = null
    let createdAt = 0
    let hadEvent = false
    let invalidJson = false
    if (fetched.event) {
      hadEvent = true
      createdAt = fetched.event.created_at
      object = parseKind0Object(fetched.event.content ?? '')
      invalidJson = object === null
    }
    if (
      lastPublishedKind0 &&
      lastPublishedKind0.pubkey === pubkey &&
      lastPublishedKind0.createdAt >= createdAt
    ) {
      object = lastPublishedKind0.object
      createdAt = lastPublishedKind0.createdAt
      hadEvent = true
      invalidJson = false
    }
    return { object, createdAt, complete: fetched.complete, hadEvent, invalidJson }
  }

  async function getMyProfile(): Promise<{
    name?: string
    displayName?: string
    picture?: string
    about?: string
  } | null> {
    const { pubkey } = deps.ensureIdentity()
    const snapshot = await loadOwnKind0()
    if (deps.ensureIdentity().pubkey !== pubkey) return null
    if (!snapshot.object) return null
    const parsed = parseKind0Profile(JSON.stringify(snapshot.object))
    return {
      name: parsed.name,
      displayName: parsed.displayName,
      picture: parsed.picture,
      about: parsed.about,
    }
  }

  async function updateProfile(metadata: {
    name?: string
    displayName?: string
    picture?: string
    about?: string
  }): Promise<string> {
    let release: () => void = () => {}
    const previousWrite = profileWriteChain
    profileWriteChain = new Promise<void>((resolve) => {
      release = resolve
    })
    await previousWrite
    try {
      const { pubkey } = deps.ensureIdentity()
      const snapshot = await loadOwnKind0()
      if (deps.ensureIdentity().pubkey !== pubkey) {
        throw new Error('Identity changed during profile update.')
      }
      if (snapshot.invalidJson) {
        throw new Error('Existing profile metadata is not valid JSON.')
      }
      if (!snapshot.complete) {
        const ownRecent = lastPublishedKind0 != null && lastPublishedKind0.pubkey === pubkey
        if (!ownRecent) {
          throw new Error('Profile fetch timed out; not overwriting metadata.')
        }
      }
      const next = applyProfilePatch(snapshot.object, metadata)
      const createdAt = deps.nowSec()
      const id = await deps.publish({
        kind: 0,
        content: JSON.stringify(next),
        tags: [],
      })
      if (deps.ensureIdentity().pubkey === pubkey) {
        lastPublishedKind0 = { pubkey, createdAt, object: next }
      }
      return id
    } finally {
      release()
    }
  }

  function clearLastPublishedKind0(): void {
    lastPublishedKind0 = null
  }

  return { getMyProfile, updateProfile, clearLastPublishedKind0 }
}
