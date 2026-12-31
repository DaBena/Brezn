import { useEffect, useMemo, useRef, useState } from 'react'
import type { Filter } from '../lib/nostrPrimitives'
import type { BreznNostrClient } from '../lib/nostrClient'
import {
  pickNewerProfile,
  profileFromKind0,
  profileHasDisplayFields,
  type ProfileRecord,
} from '../lib/profileMeta'
import {
  profileMetadataCacheReadMany,
  profileMetadataCacheUpsertFromKind0,
} from '../lib/profileMetadataCache'

export type Profile = ProfileRecord

export function useProfiles(params: {
  client: BreznNostrClient
  pubkeys: string[]
  isOffline: boolean
}) {
  const { client, pubkeys, isOffline } = params

  // Same multiset must produce the same key even if `pubkeys` order changes each render.
  const pubkeyKey = [...new Set(pubkeys)].sort().join(',')
  const limitedPubkeys = useMemo(
    () => (pubkeyKey ? pubkeyKey.split(',').filter(Boolean).slice(0, 500) : []),
    [pubkeyKey],
  )
  const activeKey = pubkeyKey

  const [state, setState] = useState<{ key: string; map: Map<string, Profile> }>({
    key: '',
    map: new Map(),
  })

  const seenMetadataIdsRef = useRef<Set<string>>(new Set())
  const scopeKeyRef = useRef<string>('')

  useEffect(() => {
    if (!pubkeyKey) return

    const pubkeySet = new Set(limitedPubkeys)

    if (scopeKeyRef.current !== activeKey) {
      scopeKeyRef.current = activeKey
      seenMetadataIdsRef.current = new Set()
    }

    let cancelled = false
    const pending: Profile[] = []
    let flushScheduled = false

    const flush = () => {
      flushScheduled = false
      if (cancelled || pending.length === 0) return
      const batch = pending.splice(0, pending.length)
      setState((prevState) => {
        const base = prevState.key === activeKey ? prevState.map : new Map()
        let next: Map<string, Profile> | null = null
        const map = () => {
          if (!next) next = new Map(base)
          return next
        }
        for (const incoming of batch) {
          const current = (next ?? base).get(incoming.pubkey)
          if (!profileHasDisplayFields(incoming)) {
            if (!current) continue
            if ((incoming.kind0CreatedAt ?? 0) < (current.kind0CreatedAt ?? 0)) continue
            map().delete(incoming.pubkey)
            continue
          }
          const nextProfile = pickNewerProfile(current, incoming)
          if (nextProfile === current) continue
          map().set(incoming.pubkey, nextProfile)
        }
        if (!next) return prevState
        return { key: activeKey, map: next }
      })
    }

    const commit = (incoming: Profile) => {
      pending.push(incoming)
      if (flushScheduled) return
      flushScheduled = true
      queueMicrotask(flush)
    }

    void profileMetadataCacheReadMany(limitedPubkeys)
      .then((rows) => {
        if (cancelled) return
        for (const pk of limitedPubkeys) {
          const row = rows.get(pk)
          if (!row) continue
          commit(profileFromKind0(pk, row.content, row.createdAt))
        }
      })
      .catch(() => {})

    if (isOffline) {
      return () => {
        cancelled = true
        pending.length = 0
      }
    }

    const filter: Filter = { kinds: [0], authors: limitedPubkeys, limit: 500 }

    const unsub = client.subscribe(filter, {
      onevent: (evt) => {
        if (cancelled) return
        if (evt.kind !== 0) return
        if (!pubkeySet.has(evt.pubkey)) return
        if (seenMetadataIdsRef.current.has(evt.id)) return
        seenMetadataIdsRef.current.add(evt.id)

        void profileMetadataCacheUpsertFromKind0(evt).catch(() => {})
        commit(profileFromKind0(evt.pubkey, evt.content ?? '', evt.created_at))
      },
    })

    return () => {
      cancelled = true
      pending.length = 0
      unsub()
    }
  }, [client, isOffline, activeKey, limitedPubkeys, pubkeyKey])

  const profilesByPubkey = useMemo(() => {
    const map = state.key === activeKey ? state.map : new Map<string, Profile>()
    const out = new Map<string, Profile>()
    const pkList = pubkeyKey ? pubkeyKey.split(',').filter(Boolean).slice(0, 500) : []
    for (const pk of pkList) {
      const p = map.get(pk)
      if (p) out.set(pk, p)
    }
    return out
  }, [state, activeKey, pubkeyKey])

  return { profilesByPubkey }
}
