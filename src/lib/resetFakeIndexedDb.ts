import Dexie from 'dexie'
import { IDBFactory } from 'fake-indexeddb'

/**
 * Drop the in-memory IndexedDB factory.
 * Dexie caches `indexedDB` at module load, and `vi.resetModules()` does not close
 * open connections, so deleting the database can finish and a leftover persist
 * then restore the previous identity.
 */
export function resetFakeIndexedDb(): void {
  const factory = new IDBFactory()
  Dexie.dependencies.indexedDB = factory
  globalThis.indexedDB = factory
  if (typeof window !== 'undefined') {
    window.indexedDB = factory
  }
}
