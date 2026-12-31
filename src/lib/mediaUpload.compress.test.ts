import { afterEach, describe, expect, it, vi } from 'vitest'
import { compressImage } from './mediaUpload'

describe('compressImage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('falls back to Image decoding when createImageBitmap rejects', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('SVG decode failed')
      }),
    )

    class FakeImage {
      width = 32
      height = 32
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('Image', FakeImage)

    const originalCreateElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag !== 'canvas') return originalCreateElement(tag)
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toBlob: (cb: (blob: Blob | null) => void) => {
          cb(new Blob(['jpeg'], { type: 'image/jpeg' }))
        },
      } as unknown as HTMLCanvasElement
    })

    const svg = new File(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], 'icon.svg', {
      type: 'image/svg+xml',
    })
    const out = await compressImage(svg)
    expect(out.type).toBe('image/jpeg')
    expect(out.name).toBe('icon.jpg')
  })
})
