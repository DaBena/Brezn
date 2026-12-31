import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nip19 } from '../lib/nostrPrimitives'
import { formatRelativeChatTime } from '../lib/formatRelativeTime'
import { GET_CONVERSATIONS_UI_TIMEOUT_MS } from '../lib/constants'
import type { BreznNostrClient, Conversation } from '../lib/nostrClient'
import { contentMatchesMutedTerms } from '../lib/moderation'
import { shortNpub } from '../lib/nostrUtils'
import { parseSearchTargetPubkey } from '../lib/nip50Search'
import { buttonBase } from '../lib/buttonStyles'
import { Sheet } from './Sheet'
import { DMSheet } from './DMSheet'

/** Hide conversations from blocked pubkeys and inbound-only threads whose latest peer preview hits the keyword list. */
function conversationVisible(
  conv: Conversation,
  mutedTerms: string[],
  blockedSet: Set<string>,
): boolean {
  if (blockedSet.has(conv.pubkey.toLowerCase())) return false
  if (!mutedTerms.length) return true
  const peerBlob = conv.lastPeerTextForModeration ?? conv.lastPeerPreview ?? ''
  if (!contentMatchesMutedTerms(peerBlob, mutedTerms)) return true
  const peerAt = conv.lastPeerMessageAt ?? 0
  const viewerAt = conv.lastViewerMessageAt ?? 0
  return viewerAt > peerAt
}

export function ConversationsSheet(props: {
  open: boolean
  onClose: () => void
  client: BreznNostrClient
  mutedTerms: string[]
  blockedPubkeys: string[]
  isOffline: boolean
  onBlockUser: (pubkey: string) => Promise<void>
  onOpenProfile?: (pubkey: string) => void
}) {
  const { t } = useTranslation()
  const {
    open,
    onClose,
    client,
    mutedTerms,
    blockedPubkeys,
    isOffline,
    onBlockUser,
    onOpenProfile,
  } = props
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedPubkey, setSelectedPubkey] = useState<string | null>(null)
  const [startTarget, setStartTarget] = useState('')
  const [startError, setStartError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const abort = new AbortController()
    // Avoid synchronous setState inside effect body (lint rule).
    Promise.resolve().then(() => {
      if (cancelled) return
      setLoading(true)
      setError(null)
      setConversations([])
      setSelectedPubkey(null)
    })

    // Check if browser reports offline
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      Promise.resolve().then(() => {
        if (cancelled) return
        setError(t('chat.offline'))
        setLoading(false)
      })
      return () => {
        cancelled = true
        abort.abort()
      }
    }

    let uiTimeout: ReturnType<typeof setTimeout> | undefined
    const clearUiTimeout = () => {
      if (uiTimeout !== undefined) {
        clearTimeout(uiTimeout)
        uiTimeout = undefined
      }
    }

    uiTimeout = setTimeout(() => {
      if (cancelled) return
      setError(t('chat.timeout'))
      setLoading(false)
    }, GET_CONVERSATIONS_UI_TIMEOUT_MS)

    client
      .getConversations({
        signal: abort.signal,
        onProgress: (convos) => {
          if (cancelled) return
          clearUiTimeout()
          setConversations(convos)
          setLoading(false)
        },
      })
      .then((convos) => {
        if (cancelled) return
        clearUiTimeout()
        setConversations(convos)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        clearUiTimeout()
        setError(err instanceof Error ? err.message : t('chat.loadError'))
        setLoading(false)
      })

    return () => {
      cancelled = true
      abort.abort()
      clearUiTimeout()
    }
  }, [open, client, t])

  const blockedSet = useMemo(
    () => new Set(blockedPubkeys.map((p) => p.toLowerCase())),
    [blockedPubkeys],
  )

  const visibleConversations = useMemo(
    () => conversations.filter((c) => conversationVisible(c, mutedTerms, blockedSet)),
    [conversations, mutedTerms, blockedSet],
  )

  return (
    <>
      <Sheet open={open && !selectedPubkey} title={t('chat.title')} onClose={onClose}>
        <form
          className="mt-4 space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            const pubkey = parseSearchTargetPubkey(startTarget)
            if (!pubkey) {
              setStartError(t('chat.invalidTarget'))
              return
            }
            if (pubkey === client.getPublicIdentity().pubkey.toLowerCase()) {
              setStartError(t('chat.cannotMessageSelf'))
              return
            }
            if (blockedPubkeys.includes(pubkey)) {
              setStartError(t('chat.blockedTarget'))
              return
            }
            setStartError(null)
            setSelectedPubkey(pubkey)
          }}
        >
          <label
            className="block text-xs font-semibold text-brezn-muted"
            htmlFor="chat-start-target"
          >
            {t('chat.startLabel')}
          </label>
          <div className="flex gap-2">
            <input
              id="chat-start-target"
              value={startTarget}
              onChange={(e) => {
                setStartTarget(e.target.value)
                setStartError(null)
              }}
              placeholder={t('chat.startPlaceholder')}
              className="min-w-0 flex-1 rounded-lg border border-brezn-text bg-brezn-bg px-2.5 py-1.5 font-mono text-sm outline-none"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <button
              type="submit"
              disabled={!startTarget.trim()}
              className={`shrink-0 rounded-xl px-3 py-2 text-xs font-semibold ${buttonBase}`}
            >
              {t('chat.start')}
            </button>
          </div>
          {startError ? <p className="text-xs text-brezn-error">{startError}</p> : null}
        </form>
        <div className="mt-4 space-y-2">
          {loading ? (
            <div className="text-center text-sm text-brezn-muted py-8">{t('chat.loading')}</div>
          ) : error ? (
            <div className="py-8 text-center text-sm text-brezn-error">{error}</div>
          ) : visibleConversations.length === 0 ? (
            <div className="text-center text-sm text-brezn-muted py-8">{t('chat.empty')}</div>
          ) : (
            visibleConversations.map((conv) => (
              <button
                key={conv.pubkey}
                onClick={() => setSelectedPubkey(conv.pubkey)}
                className="w-full text-left rounded-lg border border-brezn-border bg-brezn-bg p-4 focus:outline-none"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-sm font-semibold text-brezn-text truncate">
                      {shortNpub(nip19.npubEncode(conv.pubkey), 12, 8)}
                    </div>
                    <div className="mt-1 text-xs text-brezn-muted truncate">
                      {conv.lastMessagePreview}
                    </div>
                  </div>
                  <div className="shrink-0 text-[10px] text-brezn-text">
                    {formatRelativeChatTime(t, conv.lastMessageAt)}
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      </Sheet>

      {selectedPubkey ? (
        <DMSheet
          open
          onClose={() => setSelectedPubkey(null)}
          client={client}
          otherPubkey={selectedPubkey}
          mutedTerms={mutedTerms}
          blockedPubkeys={blockedPubkeys}
          isOffline={isOffline}
          onOpenProfile={onOpenProfile}
          onBlockUser={onBlockUser}
        />
      ) : null}
    </>
  )
}
