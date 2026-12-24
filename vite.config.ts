import fs from 'node:fs'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
function normalizeBasePath(input?: string) {
  if (!input || input === '/') return '/'
  const withLeadingSlash = input.startsWith('/') ? input : `/${input}`
  return withLeadingSlash.endsWith('/') ? withLeadingSlash : `${withLeadingSlash}/`
}

const base = normalizeBasePath(process.env.BASE_PATH)

/** UI languages loaded on demand. English stays in the main bundle as fallback. */
const lazyLocaleCodes = fs
  .readdirSync('src/locales')
  .filter((file) => file.endsWith('.json') && file !== 'en.json')
  .map((file) => file.replace(/\.json$/, ''))

/** Last package segment under node_modules (handles nested .pnpm paths). */
function npmPackageFromModuleId(id: string): string | null {
  const n = id.replace(/\\/g, '/')
  const idx = n.lastIndexOf('/node_modules/')
  if (idx === -1) return null
  const rest = n.slice(idx + '/node_modules/'.length)
  if (rest.startsWith('@')) {
    const parts = rest.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null
  }
  const top = rest.split('/')[0]
  return top || null
}

export default defineConfig({
  base,
  build: {
    chunkSizeWarningLimit: 1024,
    /** iOS 15 / Safari 15 — native ESM; avoid plugin-legacy (SystemJS + sniff) for fewer moving parts. */
    target: ['es2020', 'safari15', 'ios15'],
    rollupOptions: {
      output: {
        manualChunks(id) {
          const pkg = npmPackageFromModuleId(id)
          if (!pkg) return undefined
          if (pkg === 'react' || pkg === 'react-dom' || pkg === 'scheduler') {
            return 'vendor-react'
          }
          if (pkg === 'use-sync-external-store') return 'vendor-react'
          if (pkg === 'i18next' || pkg === 'react-i18next') return 'vendor-i18n'
          if (pkg === '@nostr-dev-kit/ndk') return 'vendor-ndk'
          if (pkg === 'nostr-tools') return 'vendor-nostr-tools'
          if (pkg.startsWith('@noble/') || pkg.startsWith('@scure/')) return 'vendor-noble'
          if (pkg === 'dexie') return 'vendor-dexie'
          if (pkg === 'leaflet') return 'vendor-leaflet'
          return undefined
        },
      },
    },
  },
  plugins: [
    react(),
    VitePWA({
      // We register manually in-app to show an update toast.
      registerType: 'prompt',
      injectRegister: null,
      manifestFilename: 'manifest.json',
      includeAssets: [
        'icons/brezn.svg',
        'icons/brezn-192.png',
        'icons/brezn-512.png',
        'offline.html',
        'fatal-handler.js',
        'schema.jsonld',
      ],
      manifest: {
        name: 'Brezn',
        short_name: 'Brezn',
        description: 'Nostr-Client für lokale Posts.',
        start_url: `${base}?utm_source=pwa`,
        scope: base,
        display: 'standalone',
        background_color: '#161618',
        theme_color: '#161618',
        lang: 'de',
        dir: 'ltr',
        icons: [
          {
            src: `${base}icons/brezn.svg`,
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: `${base}icons/brezn-192.png`,
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: `${base}icons/brezn-512.png`,
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: `${base}icons/brezn-192.png`,
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: `${base}icons/brezn-512.png`,
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        orientation: 'portrait',
        categories: ['social', 'utilities'],
        // Prefer maskable icons, but fallback to regular icons if not available
        prefer_related_applications: false,
      },
      workbox: {
        // Only use globPatterns in production to avoid dev-dist warnings
        ...(process.env.NODE_ENV === 'production' && {
          globPatterns: ['**/*.{js,css,html,svg,png,ico,txt,woff2}'],
          globIgnores: lazyLocaleCodes.map((code) => `**/${code}-*.js`),
          runtimeCaching: [
            {
              urlPattern: ({ url }) =>
                new RegExp(`/((?:${lazyLocaleCodes.join('|')}))-[^/]+\\.js$`).test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'brezn-locales',
                expiration: { maxEntries: 8 },
              },
            },
          ],
        }),
        // Only use navigateFallback in production - in dev mode, let Vite handle routing
        ...(process.env.NODE_ENV === 'production' && {
          navigateFallback: `${base}offline.html`,
          navigateFallbackDenylist: [/^\/api\//],
        }),
        // No runtime cache for remote images or map tiles. Those URLs can outlive
        // the session and are finer-grained than the geohash Brezn publishes.
        // App icons stay in the precache via globPatterns.
      },
      devOptions: {
        enabled: false, // Disable Workbox in dev mode to avoid warnings about Vite dev resources
        type: 'module', // Use module type if enabled
      },
    }),
  ],
  test: {
    environment: 'jsdom',
    ...(process.platform === 'win32' ? { fileParallelism: false } : {}),
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**'],
  },
})
