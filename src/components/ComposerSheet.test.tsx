import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../i18n/i18n'
import { ComposerSheet } from './ComposerSheet'

vi.mock('./GeohashMap', () => ({
  GeohashMap: () => <div data-testid="geohash-map" />,
}))

afterEach(() => {
  cleanup()
})

describe('ComposerSheet publish failures', () => {
  it('keeps the draft and stays open when publish rejects', async () => {
    const onClose = vi.fn()
    const onPublish = vi.fn(async () => {
      throw new Error('Relay rejected the event')
    })

    render(<ComposerSheet open onClose={onClose} viewerGeo5="u0m1x" onPublish={onPublish} />)

    const body = screen.getByTestId('composer-body')
    fireEvent.change(body, { target: { value: 'draft stays here' } })
    fireEvent.click(screen.getByRole('button', { name: 'Publish post' }))

    await waitFor(() => {
      expect(screen.getByText('Relay rejected the event')).toBeTruthy()
    })
    expect((screen.getByTestId('composer-body') as HTMLTextAreaElement).value).toBe(
      'draft stays here',
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('asks for a map pick and does not publish when no location is set', () => {
    const onPublish = vi.fn(async () => {})

    render(<ComposerSheet open onClose={() => {}} viewerGeo5={null} onPublish={onPublish} />)

    fireEvent.change(screen.getByTestId('composer-body'), {
      target: { value: 'needs a cell' },
    })

    expect(screen.getByText('Pick a location on the map before publishing.')).toBeTruthy()
    expect(screen.getByTestId('geohash-map')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Publish post' })).toHaveProperty('disabled', true)
    expect(onPublish).not.toHaveBeenCalled()
  })
})
