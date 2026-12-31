import type { Event } from './nostrPrimitives'
import { NOSTR_KINDS } from './breznNostr'
import { isNip52CalendarKind, upsertFeedEvents } from './nip52'
import { isReplyNote } from './nostrUtils'

/** Merge a batch of incoming feed roots into `prev` (order within `incoming` is preserved). */
export function mergeFeedIncoming(prev: Event[], incoming: Event[]): Event[] {
  let next = prev
  const seen = new Set(prev.map((e) => e.id))
  for (const evt of incoming) {
    if (evt.kind === NOSTR_KINDS.note) {
      if (isReplyNote(evt)) continue
      if (seen.has(evt.id)) continue
      seen.add(evt.id)
      next = [evt, ...next]
    } else if (isNip52CalendarKind(evt.kind)) {
      next = upsertFeedEvents(next, evt)
      seen.clear()
      for (const e of next) seen.add(e.id)
    }
  }
  return next
}

/** Keep the newest `max` events. Input does not need to be sorted. */
export function capFeedEvents(events: Event[], max: number): Event[] {
  if (events.length <= max) return events
  return [...events].sort((a, b) => b.created_at - a.created_at).slice(0, max)
}

/** How many merged events were not already in `prev` (by id). */
export function countNewlyMergedFeedEvents(prev: Event[], merged: Event[]): number {
  const prevIds = new Set(prev.map((e) => e.id))
  let n = 0
  for (const evt of merged) {
    if (!prevIds.has(evt.id)) n += 1
  }
  return n
}
