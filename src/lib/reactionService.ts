import type { Event } from './nostrPrimitives'
import type { BreznNostrClient } from './nostrClient'
import { NOSTR_KINDS } from './breznNostr'

export async function reactToPost(
  client: BreznNostrClient,
  evt: Event,
  onError?: (error: Error) => void,
): Promise<void> {
  try {
    await client.publish({
      kind: NOSTR_KINDS.reaction,
      content: '+',
      tags: [
        ['e', evt.id],
        ['p', evt.pubkey],
      ],
    })
  } catch (error) {
    const err = error instanceof Error ? error : new Error('Reaction failed.')
    if (onError) {
      onError(err)
      return
    }
    throw err
  }
}
