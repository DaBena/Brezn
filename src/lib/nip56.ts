/** NIP-56 report type when the UI only has a free-text reason. */
export const NIP56_REPORT_TYPE_OTHER = 'other'

/** NIP-56: report type is the third field of `p` / `e`, reason stays in content. */
export function nip56ReportTags(pubkey: string, eventId?: string): string[][] {
  const tags: string[][] = [['p', pubkey, NIP56_REPORT_TYPE_OTHER]]
  if (eventId) tags.push(['e', eventId, NIP56_REPORT_TYPE_OTHER])
  return tags
}
