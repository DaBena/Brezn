import { expect, test } from '@playwright/test'
import { LAST_LOCATION_KEY, STORAGE_WRITE_CONSENT_KEY } from '../src/lib/constants'

test.describe('happy path', () => {
  test('picks a cell, then opens composer, settings, and a thread', async ({ page }) => {
    await page.goto('./')
    await expect(page.getByTestId('bootstrap-loading')).toBeHidden({ timeout: 60_000 })

    const map = page.getByTestId('geohash-map')
    await expect(map).toBeVisible({ timeout: 30_000 })
    await expect(map).toHaveClass(/leaflet-container/)
    await map.click({ position: { x: 180, y: 120 } })

    await expect(page.getByTestId('geohash-map')).toHaveCount(0, { timeout: 15_000 })
    await expect
      .poll(async () =>
        page.evaluate((key) => localStorage.getItem(key), STORAGE_WRITE_CONSENT_KEY),
      )
      .toBe('true')
    await expect
      .poll(async () => page.evaluate((key) => localStorage.getItem(key), LAST_LOCATION_KEY))
      .not.toBeNull()

    await page.getByTestId('compose-open').click()
    const composer = page.getByRole('dialog')
    await expect(composer.getByTestId('composer-body')).toBeVisible()
    await composer.getByTestId('sheet-close').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await page.getByTestId('nav-menu').click()
    const settings = page.getByRole('dialog')
    await expect(settings).toBeVisible()
    await settings.getByTestId('sheet-close').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    const post = page.getByTestId('feed-post').first()
    await expect(post).toBeVisible({ timeout: 45_000 })
    await post.click({ position: { x: 4, y: 4 } })
    await expect(page.getByRole('dialog').getByTestId('thread-reply')).toBeVisible({
      timeout: 20_000,
    })
    await page.getByRole('dialog').getByTestId('sheet-close').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})
