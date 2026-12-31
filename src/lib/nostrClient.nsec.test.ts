import 'fake-indexeddb/auto'
import { bytesToHex } from '@noble/hashes/utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BREZN_APP_STATE_LS_KEY } from './constants'
import { generateSecretKey, getPublicKey, nip19 } from './nostrPrimitives'

async function deleteBreznStorage(): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  await new Promise<void>((resolve) => {
    const deleteReq = indexedDB.deleteDatabase('brezn-storage')
    deleteReq.onsuccess = () => resolve()
    deleteReq.onerror = () => resolve()
  })
}

describe('nsec handling', () => {
  beforeEach(async () => {
    vi.resetModules()
    localStorage.clear()
    await deleteBreznStorage()
  })

  it.skipIf(typeof indexedDB === 'undefined')(
    'imports an nsec and reloads it without writing the secret to localStorage',
    async () => {
      const { grantBreznIndexedDbWrites, readIndexedDbValue } = await import('./storage')
      grantBreznIndexedDbWrites()
      const sk = generateSecretKey()
      const skHex = bytesToHex(sk)
      const nsec = nip19.nsecEncode(sk)
      const pubkey = getPublicKey(sk)

      vi.resetModules()
      const first = await import('./nostrClient')
      await first.whenIdentityStorageSettled
      const client = first.createNostrClient()
      client.setIdentity(nsec)
      expect(client.getPrivateIdentity()).toEqual({ skHex, nsec })
      expect(client.getPublicIdentity()).toEqual({
        pubkey,
        npub: nip19.npubEncode(pubkey),
      })
      expect(await client.revealNsec()).toBe(nsec)

      const mirror = JSON.parse(localStorage.getItem(BREZN_APP_STATE_LS_KEY) || '{}') as {
        skHex?: string
        pubkey?: string
      }
      expect(mirror.pubkey).toBe(pubkey)
      expect(mirror.skHex).toBeUndefined()
      expect(JSON.stringify(mirror)).not.toContain(nsec)
      expect(JSON.stringify(mirror)).not.toContain(skHex)

      await vi.waitFor(async () => {
        const rec = await readIndexedDbValue<{ skHex?: string }>(BREZN_APP_STATE_LS_KEY)
        if (!rec.ok || !rec.value?.skHex || rec.value.skHex === skHex) {
          throw new Error('encrypted secret not in IndexedDB yet')
        }
      })
      const stored = await readIndexedDbValue<{ skHex?: string }>(BREZN_APP_STATE_LS_KEY)
      expect(stored.ok).toBe(true)
      if (stored.ok) {
        expect(stored.value?.skHex).not.toContain(nsec)
        expect(stored.value?.skHex).not.toBe(skHex)
      }

      vi.resetModules()
      const second = await import('./nostrClient')
      await second.whenIdentityStorageSettled
      const reloaded = second.createNostrClient()
      expect(reloaded.getPrivateIdentity()).toEqual({ skHex, nsec })
      expect(await reloaded.revealNsec()).toBe(nsec)
    },
  )

  it.skipIf(typeof indexedDB === 'undefined')(
    'rejects an invalid nsec without replacing the current identity',
    async () => {
      const { grantBreznIndexedDbWrites } = await import('./storage')
      grantBreznIndexedDbWrites()
      vi.resetModules()
      const { createNostrClient, whenIdentityStorageSettled } = await import('./nostrClient')
      await whenIdentityStorageSettled
      const client = createNostrClient()
      const before = client.getPublicIdentity()
      const npub = before.npub

      expect(() => client.setIdentity('   ')).toThrow(/cannot be empty/i)
      expect(() => client.setIdentity(npub)).toThrow(/Failed to import nsec/i)
      expect(() => client.setIdentity('nsec1not-a-real-key')).toThrow(/Failed to import nsec/i)
      expect(client.getPublicIdentity()).toEqual(before)
      expect(client.getPrivateIdentity().nsec).not.toBe(npub)
    },
  )

  it.skipIf(typeof indexedDB === 'undefined')(
    'reveals nsec only after the vault password and keeps it out of localStorage',
    async () => {
      const { grantBreznIndexedDbWrites } = await import('./storage')
      grantBreznIndexedDbWrites()
      const nsec = nip19.nsecEncode(generateSecretKey())

      vi.resetModules()
      const {
        createNostrClient,
        lockIdentityVault,
        unlockIdentityVault,
        whenIdentityStorageSettled,
      } = await import('./nostrClient')
      await whenIdentityStorageSettled
      const client = createNostrClient()
      client.setIdentity(nsec)
      await client.enablePasswordProtection('correct-horse')

      const mirror = JSON.parse(localStorage.getItem(BREZN_APP_STATE_LS_KEY) || '{}') as {
        skHex?: string
        skProtection?: string
      }
      expect(mirror.skProtection).toBe('password')
      expect(mirror.skHex).toBeUndefined()
      expect(JSON.stringify(mirror)).not.toContain(nsec)

      await expect(client.revealNsec()).rejects.toThrow(/password/i)
      await expect(client.revealNsec('wrong-password')).rejects.toThrow()
      expect(await client.revealNsec('correct-horse')).toBe(nsec)

      expect(lockIdentityVault()).toBe(true)
      expect(() => client.getPrivateIdentity()).toThrow()
      await expect(client.publish({ kind: 1, content: 'locked', tags: [] })).rejects.toThrow()
      await unlockIdentityVault('correct-horse')
      expect(client.getPrivateIdentity().nsec).toBe(nsec)
      expect(JSON.stringify(localStorage.getItem(BREZN_APP_STATE_LS_KEY))).not.toContain(nsec)
    },
  )

  it.skipIf(typeof indexedDB === 'undefined')(
    'does not adopt a cleartext secret already stored in IndexedDB',
    async () => {
      const { grantBreznIndexedDbWrites, readIndexedDbValue } = await import('./storage')
      grantBreznIndexedDbWrites()
      const sk = generateSecretKey()
      const skHex = bytesToHex(sk)
      const pubkey = getPublicKey(sk)
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('brezn-storage', 1)
        req.onupgradeneeded = () => {
          const db = req.result
          if (!db.objectStoreNames.contains('keyValueStore')) db.createObjectStore('keyValueStore')
        }
        req.onerror = () => reject(req.error ?? new Error('open failed'))
        req.onsuccess = () => {
          const db = req.result
          const tx = db.transaction('keyValueStore', 'readwrite')
          tx.objectStore('keyValueStore').put(
            {
              skHex,
              pubkey,
              npub: nip19.npubEncode(pubkey),
              mutedTerms: [],
              blockedPubkeys: [],
            },
            BREZN_APP_STATE_LS_KEY,
          )
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error ?? new Error('put failed'))
        }
      })

      vi.resetModules()
      const { createNostrClient, whenIdentityStorageSettled } = await import('./nostrClient')
      await whenIdentityStorageSettled

      const rec = await readIndexedDbValue<{ skHex?: string; pubkey?: string }>(
        BREZN_APP_STATE_LS_KEY,
      )
      expect(rec.ok && rec.value?.skHex).toBeUndefined()
      expect(rec.ok && rec.value?.pubkey).toBe(pubkey)

      const client = createNostrClient()
      expect(client.getPublicIdentity().pubkey).toBe(pubkey)
      expect(() => client.getPrivateIdentity()).toThrow(/nsec backup/i)
      expect(localStorage.getItem(BREZN_APP_STATE_LS_KEY)).not.toContain(skHex)
    },
  )

  it.skipIf(typeof indexedDB === 'undefined')(
    'persists device protection after disabling the password vault',
    async () => {
      const { grantBreznIndexedDbWrites } = await import('./storage')
      grantBreznIndexedDbWrites()
      const nsec = nip19.nsecEncode(generateSecretKey())

      vi.resetModules()
      const first = await import('./nostrClient')
      await first.whenIdentityStorageSettled
      const client = first.createNostrClient()
      client.setIdentity(nsec)
      await client.enablePasswordProtection('correct-horse')
      client.setMutedTerms(['persist-after-vault'])
      await client.disablePasswordProtection('correct-horse')
      expect(client.getSkProtection()).toBe('device')
      expect(client.getPrivateIdentity().nsec).toBe(nsec)

      vi.resetModules()
      const second = await import('./nostrClient')
      await second.whenIdentityStorageSettled
      const reloaded = second.createNostrClient()
      expect(reloaded.getSkProtection()).toBe('device')
      expect(reloaded.isSecretKeyLocked()).toBe(false)
      expect(reloaded.getPrivateIdentity().nsec).toBe(nsec)
      expect(reloaded.getMutedTerms()).toEqual(['persist-after-vault'])
    },
  )
})
