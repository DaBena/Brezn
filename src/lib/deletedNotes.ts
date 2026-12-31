import { loadJsonSync, saveJsonSync } from './storage'

const DELETED_NOTES_KEY = 'brezn:deleted-notes:v1'

export function loadDeletedNoteIds(): string[] {
  if (deletedIdsCache) return [...deletedIdsCache]
  const raw = loadJsonSync<string[]>(DELETED_NOTES_KEY, [])
  const ids = Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []
  deletedIdsCache = ids
  return [...ids]
}

export function saveDeletedNoteIds(ids: string[]): void {
  deletedIdsCache = [...ids]
  saveJsonSync(DELETED_NOTES_KEY, ids)
}

let deletedIdsCache: string[] | null = null

export function addDeletedNoteId(id: string): void {
  const ids = deletedIdsCache ?? loadDeletedNoteIds()
  if (ids.includes(id)) {
    deletedIdsCache = ids
    return
  }
  ids.push(id)
  deletedIdsCache = ids
  saveDeletedNoteIds(ids)
}
