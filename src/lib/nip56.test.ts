import { describe, expect, it } from 'vitest'
import { nip56ReportTags, NIP56_REPORT_TYPE_OTHER } from './nip56'

describe('nip56ReportTags', () => {
  it('puts the report type on the p tag', () => {
    expect(nip56ReportTags('a'.repeat(64))).toEqual([
      ['p', 'a'.repeat(64), NIP56_REPORT_TYPE_OTHER],
    ])
  })

  it('adds an e tag with the same report type', () => {
    expect(nip56ReportTags('a'.repeat(64), 'b'.repeat(64))).toEqual([
      ['p', 'a'.repeat(64), 'other'],
      ['e', 'b'.repeat(64), 'other'],
    ])
  })
})
