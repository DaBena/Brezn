import { describe, expect, it } from 'vitest'
import { GET_MY_PROFILE_FETCH_TIMEOUT_MS, SEARCH_SUPPORT_PROBE_TIMEOUT_MS } from './constants'

/** SimplePool connect wait used by Brezn plus nostr-tools baseEoseTimeout. */
const SIMPLEPOOL_FETCH_BUDGET_MS = 5_000 + 4_400

describe('relay fetch timeouts', () => {
  it('lets profile and search-probe waits cover connect plus EOSE', () => {
    expect(GET_MY_PROFILE_FETCH_TIMEOUT_MS).toBeGreaterThanOrEqual(SIMPLEPOOL_FETCH_BUDGET_MS)
    expect(SEARCH_SUPPORT_PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(SIMPLEPOOL_FETCH_BUDGET_MS)
  })
})
