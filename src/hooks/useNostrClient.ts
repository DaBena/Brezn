import { createNostrClient, type BreznNostrClient } from '../lib/nostrClient'

let appClient: BreznNostrClient | null = null

export function useNostrClient() {
  // Survive React Strict Mode remounts; tests still construct clients via createNostrClient().
  if (!appClient) appClient = createNostrClient()
  return appClient
}
