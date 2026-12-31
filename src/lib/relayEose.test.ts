import { describe, expect, it, vi } from 'vitest'
import { runOnEoseUnlessClosed } from './relayEose'

describe('runOnEoseUnlessClosed', () => {
  it('runs the EOSE handler after the current turn when the subscription stayed open', async () => {
    const onEose = vi.fn()
    runOnEoseUnlessClosed(() => false, onEose)
    expect(onEose).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(onEose).toHaveBeenCalledTimes(1)
  })

  it('skips the EOSE handler when close wins in the same turn', async () => {
    const onEose = vi.fn()
    let closed = false
    runOnEoseUnlessClosed(() => closed, onEose)
    closed = true
    await Promise.resolve()
    expect(onEose).not.toHaveBeenCalled()
  })
})
