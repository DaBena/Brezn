import type { BreznNostrClient } from './nostrClient'
import { NOSTR_KINDS } from './breznNostr'
import { nip56ReportTags } from './nip56'

/** Optional NIP-56 report, then the local block callback. Empty reason skips the report. */
export async function publishReportAndBlock(opts: {
  client: BreznNostrClient
  pubkey: string
  eventId?: string
  reason: string
  onBlockUser: (pubkey: string) => Promise<void>
}): Promise<void> {
  const reason = opts.reason.trim()
  if (reason) {
    await opts.client.publish({
      kind: NOSTR_KINDS.report,
      content: reason,
      tags: nip56ReportTags(opts.pubkey, opts.eventId),
    })
  }
  await opts.onBlockUser(opts.pubkey)
}
