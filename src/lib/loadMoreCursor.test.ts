import { describe, expect, it } from 'vitest'
import { computeNextUntilCursor } from './loadMoreCursor'

describe('computeNextUntilCursor', () => {
  it('returns null when the batch merged new notes', () => {
    expect(
      computeNextUntilCursor({
        mergedNewCount: 2,
        requestUntil: 1000,
        batchRelayCount: 2,
        batchMinCreated: 900,
        feedOldestCreated: 800,
        feedNewestCreated: 950,
      }),
    ).toBeNull()
  })

  it('steps to just before the oldest relay event on a duplicate-only page', () => {
    expect(
      computeNextUntilCursor({
        mergedNewCount: 0,
        requestUntil: 1000,
        batchRelayCount: 4,
        batchMinCreated: 900,
        feedOldestCreated: 800,
        feedNewestCreated: 950,
      }),
    ).toBe(899)
  })

  it('returns null when the duplicate page has a non-positive min timestamp', () => {
    expect(
      computeNextUntilCursor({
        mergedNewCount: 0,
        requestUntil: 1000,
        batchRelayCount: 1,
        batchMinCreated: 0,
        feedOldestCreated: 800,
        feedNewestCreated: 950,
      }),
    ).toBeNull()
  })

  it('backs up by the feed time span on an empty relay page', () => {
    expect(
      computeNextUntilCursor({
        mergedNewCount: 0,
        requestUntil: 1000,
        batchRelayCount: 0,
        batchMinCreated: null,
        feedOldestCreated: 800,
        feedNewestCreated: 950,
      }),
    ).toBe(850)
  })

  it('returns null when until cannot move further back', () => {
    expect(
      computeNextUntilCursor({
        mergedNewCount: 0,
        requestUntil: 1,
        batchRelayCount: 0,
        batchMinCreated: null,
        feedOldestCreated: 1,
        feedNewestCreated: 1,
      }),
    ).toBeNull()
  })
})
