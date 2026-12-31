import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ProfileAvatar } from './ProfileAvatar'

afterEach(() => {
  cleanup()
})

describe('ProfileAvatar', () => {
  it('shows the placeholder when no picture URL is given', () => {
    const { container } = render(<ProfileAvatar src={null} className="h-6 w-6" iconSize={14} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('svg')).toBeTruthy()
  })

  it('falls back to the placeholder after the image fails', () => {
    const { container } = render(
      <ProfileAvatar src="https://cdn.example/a.png" className="h-6 w-6" iconSize={14} />,
    )
    const img = container.querySelector('img')
    expect(img).toBeTruthy()
    fireEvent.error(img!)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('svg')).toBeTruthy()
  })
})
