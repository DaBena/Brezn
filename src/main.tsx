import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import './index.css'
import { ensureUiLocale, i18n } from './i18n/i18n'
import { Root } from './Root'
import { BREZN_APP_STATE_LS_KEY } from './lib/constants'
import { applyBreznThemeToDocument } from './lib/themeDom'

// Initialize theme from localStorage (before React renders to avoid flash)
function initializeTheme() {
  try {
    const stored = localStorage.getItem(BREZN_APP_STATE_LS_KEY)
    if (stored) {
      const parsed = JSON.parse(stored)
      const theme = parsed?.settings?.theme
      if (theme === 'light' || theme === 'dark') {
        applyBreznThemeToDocument(theme)
        return
      }
    }
  } catch {
    /* fall through */
  }
  applyBreznThemeToDocument('light')
}

initializeTheme()

void ensureUiLocale().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <Root />
      </I18nextProvider>
    </StrictMode>,
  )
})
