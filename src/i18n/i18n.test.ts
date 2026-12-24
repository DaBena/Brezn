import { afterEach, describe, expect, it } from 'vitest'
import { ensureUiLocale, i18n } from './i18n'

describe('ensureUiLocale', () => {
  afterEach(async () => {
    await ensureUiLocale('en')
  })

  it('loads German on demand and keeps English as fallback', async () => {
    expect(i18n.hasResourceBundle('de', 'translation')).toBe(false)
    await ensureUiLocale('de')
    expect(i18n.language).toBe('de')
    expect(i18n.t('root.loading')).toBe('Laden…')
    expect(i18n.hasResourceBundle('en', 'translation')).toBe(true)
  })

  it('switches back to the bundled English strings', async () => {
    await ensureUiLocale('de')
    await ensureUiLocale('en')
    expect(i18n.language).toBe('en')
    expect(i18n.t('root.loading')).toBe('Loading…')
  })
})
