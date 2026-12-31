import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '../../i18n/i18n'
import { GeohashSettings } from './GeohashSettings'

describe('GeohashSettings radius buttons', () => {
  it('lets plus widen the search radius by lowering geohash length', () => {
    const onGeohashLengthChange = vi.fn()
    render(
      <GeohashSettings
        geohashLength={2}
        geoCell="gc"
        onGeohashLengthChange={onGeohashLengthChange}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Increase radius' }))
    expect(onGeohashLengthChange).toHaveBeenCalledWith(1)

    fireEvent.click(screen.getByRole('button', { name: 'Decrease radius' }))
    expect(onGeohashLengthChange).toHaveBeenCalledWith(3)
  })
})
