import type { Event, Filter } from './nostrPrimitives'

/** Live REQ against a pinned relay set. The transport maps library events to Brezn `Event`. */
export type RelayTransportSubscribe = {
  filters: Filter | Filter[]
  relayUrls: string[]
  subId?: string
  closeOnEose?: boolean
  onEvent: (evt: Event) => void
  onEose?: () => void
  onClose?: (reasons: string[]) => void
}

/**
 * Relay I/O seam. `nostrClient` owns identity, persistence, and subscription lifetime;
 * the transport owns sockets and signing for the secret passed into each publish.
 */
export type RelayTransport = {
  /** False in Vitest so readiness checks do not wait on real sockets. */
  liveConnectionsEnabled: boolean
  connect(): void
  pinRelayUrls(urls: string[]): void
  poolUrls(): string[]
  connectedRelayCount(): number
  subscribe(req: RelayTransportSubscribe): () => void
  publishUnsigned(
    draft: Pick<Event, 'kind' | 'content' | 'tags'> & { created_at: number },
    skHex: string,
    relayUrls: string[],
  ): Promise<string>
  publishSigned(event: Event, relayUrls: string[]): Promise<string>
}
