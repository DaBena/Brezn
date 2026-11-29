import { beforeEach, describe, expect, it } from 'vitest'
import { LAST_LOCATION_KEY } from './constants'
import { getSavedGeo5, setSavedGeo5 } from './lastLocation'

describe('lastLocation', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('roundtrips a valid geo5', () => {
    setSavedGeo5('u0m0m')
    expect(getSavedGeo5()).toBe('u0m0m')
  })

  it('rejects invalid alphabet and wrong length', () => {
    setSavedGeo5('aaaaa')
    expect(getSavedGeo5()).toBeNull()
    localStorage.setItem(LAST_LOCATION_KEY, JSON.stringify('!!!!!'))
    expect(getSavedGeo5()).toBeNull()
    localStorage.setItem(LAST_LOCATION_KEY, JSON.stringify('u0m0'))
    expect(getSavedGeo5()).toBeNull()
  })

  it('normalizes case on read', () => {
    localStorage.setItem(LAST_LOCATION_KEY, JSON.stringify('U0M0M'))
    expect(getSavedGeo5()).toBe('u0m0m')
  })
})
