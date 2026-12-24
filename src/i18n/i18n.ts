import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '../locales/en.json'
import { resolveNavigatorLocale, type SupportedLocale } from './localeStorage'

/** English stays bundled as fallback; other UI languages load on demand. */
const localeModules = import.meta.glob<{ default: typeof en }>([
  '../locales/*.json',
  '!../locales/en.json',
])

const localeLoads = new Map<SupportedLocale, Promise<void>>()

function localeModulePath(lng: SupportedLocale): string {
  return `../locales/${lng}.json`
}

async function loadLocaleBundle(lng: SupportedLocale): Promise<void> {
  if (lng === 'en' || i18n.hasResourceBundle(lng, 'translation')) return

  const pending = localeLoads.get(lng)
  if (pending) {
    await pending
    return
  }

  const load = localeModules[localeModulePath(lng)]
  if (!load) {
    throw new Error(`Missing locale bundle: ${lng}`)
  }

  const pendingLoad = load().then((mod) => {
    i18n.addResourceBundle(lng, 'translation', mod.default, true, true)
  })
  localeLoads.set(lng, pendingLoad)
  try {
    await pendingLoad
  } finally {
    localeLoads.delete(lng)
  }
}

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
  },
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
})

/** Load the active UI language, then switch i18n to it. English remains available if the chunk fails. */
export async function ensureUiLocale(
  lng: SupportedLocale = resolveNavigatorLocale(),
): Promise<void> {
  try {
    await loadLocaleBundle(lng)
    if (i18n.language !== lng) {
      await i18n.changeLanguage(lng)
    }
  } catch {
    if (i18n.language !== 'en') {
      await i18n.changeLanguage('en')
    }
  }
}

export { i18n }
