/** Shared ports and URLs for the Playwright local-relay slice. */
export const RELAY_CONTAINER_NAME = 'brezn-e2e-relay'
export const RELAY_IMAGE =
  'scsibug/nostr-rs-relay@sha256:48d54c2d2781577cf3ed2951112f0953dc2c5e7c9d2ea20c64e8c0fa37d16e4d'
export const RELAY_WS_HOST = '127.0.0.1'
export const RELAY_WS_PORT = 7777
export const RELAY_WSS_PORT = 7443
export const RELAY_WS_URL = `ws://${RELAY_WS_HOST}:${RELAY_WS_PORT}`
export const RELAY_WSS_URL = `wss://${RELAY_WS_HOST}:${RELAY_WSS_PORT}`
export const E2E_SEED_CONTENT = 'brezn-e2e-seed'
export const BOOTSTRAP_RELAYS_REV = 1
