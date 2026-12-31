import { expect, test } from '@playwright/test'
import {
  BREZN_APP_STATE_LS_KEY,
  LAST_LOCATION_KEY,
  STORAGE_WRITE_CONSENT_KEY,
} from '../src/lib/constants'
import {
  BOOTSTRAP_RELAYS_REV,
  E2E_SEED_CONTENT,
  RELAY_WSS_URL,
} from '../scripts/e2e-relay/constants.mjs'
import { seedE2eNote } from '../scripts/e2e-relay/seed.mjs'

const localRelay = process.env.BREZN_E2E_RELAY === '1'
const localRelayUrl = process.env.BREZN_E2E_RELAY_URL ?? RELAY_WSS_URL

test.describe('happy path', () => {
  test('picks a cell, then opens composer, settings, and a thread', async ({ page }) => {
    if (localRelay) {
      await page.addInitScript(
        ({ key, url, rev }) => {
          localStorage.setItem(
            key,
            JSON.stringify({
              mutedTerms: [],
              blockedPubkeys: [],
              settings: { relays: [url], bootstrapRelaysRev: rev },
            }),
          )
        },
        { key: BREZN_APP_STATE_LS_KEY, url: localRelayUrl, rev: BOOTSTRAP_RELAYS_REV },
      )
    }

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

    if (localRelay) {
      const rawGeo = await page.evaluate((key) => localStorage.getItem(key), LAST_LOCATION_KEY)
      const geo5 = JSON.parse(rawGeo ?? 'null') as unknown
      expect(typeof geo5).toBe('string')
      await seedE2eNote(geo5 as string)
    }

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

    const post = localRelay
      ? page.getByTestId('feed-post').filter({ hasText: E2E_SEED_CONTENT })
      : page.getByTestId('feed-post').first()
    await expect(post).toBeVisible({ timeout: 45_000 })
    await post.click({ position: { x: 24, y: 48 } })
    await expect(page.getByRole('dialog').getByTestId('thread-reply')).toBeVisible({
      timeout: 20_000,
    })
    await page.getByRole('dialog').getByTestId('sheet-close').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})
