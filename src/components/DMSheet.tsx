import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nip19, type Event } from '../lib/nostrPrimitives'
import { buttonBase } from '../lib/buttonStyles'
import { formatRelativeChatTime } from '../lib/formatRelativeTime'
import { GET_CONVERSATIONS_UI_TIMEOUT_MS } from '../lib/constants'
import { contentMatchesMutedTerms } from '../lib/moderation'
import type { BreznNostrClient, DecryptedDM } from '../lib/nostrClient'
import { NOSTR_KINDS } from '../lib/breznNostr'
import { publishReportAndBlock } from '../lib/blockUser'
import { shortNpub } from '../lib/nostrUtils'
import { PostContent } from './PostContent'
import { Sheet } from './Sheet'
import { useToast } from './ToastContext'
import { BlockReportForm } from './BlockReportForm'
import { BlockUserButton } from './BlockUserButton'

function sortDms(list: DecryptedDM[]): DecryptedDM[] {
  return [...list].sort((a, b) => a.event.created_at - b.event.created_at)
}

function mergeIncomingDm(prev: DecryptedDM[], msg: DecryptedDM, fromMe: boolean): DecryptedDM[] {
  if (prev.some((m) => m.event.id === msg.event.id)) return prev
  let next = prev
  if (fromMe) {
    next = prev.filter(
      (m) =>
        !(
          m.event.id.startsWith('temp-') &&
          m.decryptedContent === msg.decryptedContent &&
          m.isFromMe
        ),
    )
  }
  return sortDms([...next, msg])
}

function mergeHistoryIntoMessages(prev: DecryptedDM[], history: DecryptedDM[]): DecryptedDM[] {
  const byId = new Map<string, DecryptedDM>()
  for (const m of history) byId.set(m.event.id, m)
  for (const m of prev) {
    if (m.event.id.startsWith('temp-')) {
      const echoed = history.some((h) => h.isFromMe && h.decryptedContent === m.decryptedContent)
      if (echoed) continue
    }
    if (!byId.has(m.event.id)) byId.set(m.event.id, m)
  }
  return sortDms([...byId.values()])
}

export function DMSheet(props: {
  open: boolean
  onClose: () => void
  client: BreznNostrClient
  otherPubkey: string
  mutedTerms: string[]
  blockedPubkeys: string[]
  isOffline: boolean
  onBlockUser: (pubkey: string) => Promise<void>
  onOpenProfile?: (pubkey: string) => void
}) {
  const { t } = useTranslation()
  const { showToast } = useToast()
  const {
    open,
    onClose,
    client,
    otherPubkey,
    mutedTerms,
    blockedPubkeys,
    isOffline,
    onBlockUser,
    onOpenProfile,
  } = props
  const [messages, setMessages] = useState<DecryptedDM[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [messageText, setMessageText] = useState('')
  const [sending, setSending] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const [blockState, setBlockState] = useState<'idle' | 'blocking'>('idle')
  const [showReportField, setShowReportField] = useState(false)
  const [reportReason, setReportReason] = useState('')
  const optimisticCleanupRef = useRef<number | null>(null)

  const myPubkey = client.getPublicIdentity().pubkey
  const peer = otherPubkey.trim().toLowerCase()
  const isBlocked = blockedPubkeys.some((b) => b.toLowerCase() === peer)

  useEffect(() => {
    if (!open || !isBlocked) return
    onClose()
  }, [open, isBlocked, onClose])

  useEffect(() => {
    if (!open) return

    let alive = true
    const abort = new AbortController()
    const me = myPubkey.trim().toLowerCase()

    setLoading(true)
    setError(null)
    setMessages([])
    setMessageText('')

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError(t('dm.offline'))
      setLoading(false)
      return
    }

    let uiTimeout: ReturnType<typeof setTimeout> | undefined
    const clearUiTimeout = () => {
      if (uiTimeout !== undefined) {
        clearTimeout(uiTimeout)
        uiTimeout = undefined
      }
    }

    uiTimeout = setTimeout(() => {
      if (!alive) return
      setError(t('dm.timeout'))
      setLoading(false)
    }, GET_CONVERSATIONS_UI_TIMEOUT_MS)

    void client
      .getDMsWith(peer, {
        signal: abort.signal,
        onProgress: (msgs) => {
          if (!alive) return
          clearUiTimeout()
          setMessages((prev) => mergeHistoryIntoMessages(prev, msgs))
          setLoading(false)
        },
      })
      .then((msgs) => {
        if (!alive) return
        clearUiTimeout()
        setMessages((prev) => mergeHistoryIntoMessages(prev, msgs))
        setLoading(false)
      })
      .catch((err) => {
        if (!alive) return
        clearUiTimeout()
        setError(err instanceof Error ? err.message : t('dm.loadError'))
        setLoading(false)
      })

    const since = Math.floor(Date.now() / 1000) - 60

    function onIncomingDm(evt: Event) {
      const parsed = client.interpretDM(evt)
      if (!parsed || parsed.otherPubkey !== peer) return
      if (!alive) return
      setMessages((prev) =>
        mergeIncomingDm(
          prev,
          {
            event: parsed.event,
            decryptedContent: parsed.decryptedContent,
            isFromMe: parsed.isFromMe,
            legacy: parsed.legacy,
          },
          parsed.isFromMe,
        ),
      )
    }

    const unsub = client.subscribeGrouped(
      [
        { kinds: [NOSTR_KINDS.giftWrap], '#p': [me], since, limit: 200 },
        { kinds: [NOSTR_KINDS.encryptedDm], authors: [me], since, limit: 200 },
        { kinds: [NOSTR_KINDS.encryptedDm], authors: [peer], '#p': [me], since },
      ],
      {
        onevent: (evt) => {
          if (blockedPubkeys.some((b) => b.toLowerCase() === peer)) return
          onIncomingDm(evt)
        },
      },
      'dm-live',
    )

    return () => {
      alive = false
      abort.abort()
      clearUiTimeout()
      unsub()
      if (optimisticCleanupRef.current != null) {
        window.clearTimeout(optimisticCleanupRef.current)
        optimisticCleanupRef.current = null
      }
    }
  }, [open, peer, myPubkey, client, t, blockedPubkeys])

  useEffect(() => {
    if (open && messages.length > 0) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [open, messages])

  async function sendMessage() {
    const content = messageText.trim()
    if (!content || sending) return

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError(t('dm.offlineSend'))
      return
    }

    setSending(true)
    setError(null)

    const tempId = `temp-${Date.now()}`
    const optimisticMessage: DecryptedDM = {
      event: {
        id: tempId,
        pubkey: myPubkey,
        created_at: Math.floor(Date.now() / 1000),
        kind: NOSTR_KINDS.privateDm,
        tags: [['p', peer]],
        content: t('dm.sendingContent'),
        sig: '',
      },
      decryptedContent: content,
      isFromMe: true,
    }
    setMessages((prev) => sortDms([...prev, optimisticMessage]))

    try {
      await client.sendDM(peer, content)
      setMessageText('')
      if (optimisticCleanupRef.current != null) window.clearTimeout(optimisticCleanupRef.current)
      optimisticCleanupRef.current = window.setTimeout(() => {
        optimisticCleanupRef.current = null
        setMessages((prev) => {
          const hasRealMessage = prev.some(
            (m) => m.event.id !== tempId && m.isFromMe && m.decryptedContent === content,
          )
          if (!hasRealMessage) return prev
          return prev.filter((m) => m.event.id !== tempId)
        })
      }, 5000)
    } catch (e) {
      setMessages((prev) => prev.filter((m) => m.event.id !== tempId))
      setError(e instanceof Error ? e.message : t('dm.sendError'))
    } finally {
      setSending(false)
    }
  }

  function handleOpenBlockFlow() {
    setShowReportField(true)
  }

  async function handleConfirmBlock() {
    if (isOffline) {
      showToast(t('thread.offlineBlock'), 'error')
      return
    }
    setBlockState('blocking')
    try {
      await publishReportAndBlock({
        client,
        pubkey: peer,
        reason: reportReason,
        onBlockUser,
      })
      setBlockState('idle')
      setShowReportField(false)
      setReportReason('')
      showToast(t('thread.userBlocked'))
      onClose()
    } catch (e) {
      setBlockState('idle')
      showToast(e instanceof Error ? e.message : t('thread.blockingFailed'), 'error')
    }
  }

  const peerNpubShort = shortNpub(nip19.npubEncode(otherPubkey), 8, 4)

  return (
    <Sheet
      open={open}
      ariaLabel={`${t('dm.titlePrefix')} ${peerNpubShort}`}
      titleElement={
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2 pr-2">
          <div className="flex min-w-0 flex-1 items-baseline gap-1 truncate text-sm font-semibold">
            <span className="shrink-0">{t('dm.titlePrefix')}</span>
            {onOpenProfile ? (
              <button
                type="button"
                onClick={() => onOpenProfile(peer)}
                className="min-w-0 truncate text-left font-mono font-semibold text-brezn-link underline underline-offset-2 hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-brezn-border rounded-sm"
                aria-label={t('dm.openPeerProfileAria')}
                title={t('dm.openPeerProfileAria')}
              >
                {peerNpubShort}
              </button>
            ) : (
              <span className="min-w-0 truncate font-mono">{peerNpubShort}</span>
            )}
          </div>
          {!isBlocked && !showReportField ? (
            <BlockUserButton
              onClick={handleOpenBlockFlow}
              disabled={blockState === 'blocking'}
              busy={blockState === 'blocking'}
            />
          ) : null}
        </div>
      }
      onClose={onClose}
      bodyVariant="fill"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        {showReportField && !isBlocked ? (
          <BlockReportForm
            pubkey={peer}
            reason={reportReason}
            onReasonChange={setReportReason}
            onCancel={() => {
              setShowReportField(false)
              setReportReason('')
            }}
            onConfirm={() => void handleConfirmBlock()}
            blocking={blockState === 'blocking'}
            isOffline={isOffline}
            framed
            className="mb-3 shrink-0"
          />
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex min-h-full flex-col items-center justify-center gap-2 px-1 py-8 text-center text-sm text-brezn-muted">
              {t('dm.loading')}
            </div>
          ) : error && messages.length === 0 ? (
            <div className="flex min-h-full flex-col items-center justify-center px-1 py-8 text-center text-sm text-brezn-error">
              {error}
            </div>
          ) : !error && messages.length === 0 ? (
            <div className="flex min-h-full flex-col items-center justify-center gap-2 px-1 py-8 text-center text-sm text-brezn-muted">
              {t('dm.empty')}
            </div>
          ) : (
            <div className="space-y-3 pb-4">
              {error ? (
                <div className="rounded-lg border border-brezn-border bg-brezn-panel px-3 py-2 text-center text-xs text-brezn-error">
                  {error}
                </div>
              ) : null}
              {messages.map((msg) => {
                const peerHidden =
                  !msg.isFromMe &&
                  mutedTerms.length > 0 &&
                  contentMatchesMutedTerms(msg.decryptedContent, mutedTerms)
                return (
                  <div
                    key={msg.event.id}
                    className={`flex ${msg.isFromMe ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[62%] rounded-lg px-4 py-2 ${
                        msg.isFromMe
                          ? 'bg-brezn-button text-brezn-text'
                          : 'bg-brezn-panel border border-brezn-border'
                      }`}
                    >
                      <div
                        className={`text-sm whitespace-pre-wrap break-words text-left ${
                          peerHidden ? 'italic text-brezn-muted' : ''
                        }`}
                      >
                        {peerHidden ? (
                          t('dm.hiddenByBlocklist')
                        ) : (
                          <PostContent
                            content={msg.decryptedContent}
                            tags={msg.event.tags}
                            compact
                            interactive
                            client={client}
                            onOpenProfile={onOpenProfile}
                          />
                        )}
                      </div>
                      {msg.legacy ? (
                        <div className="mt-1 text-[10px] text-brezn-muted">
                          {t('dm.legacyFormat')}
                        </div>
                      ) : null}
                      <div className="mt-1 text-[10px] text-brezn-text">
                        {formatRelativeChatTime(t, msg.event.created_at)}
                      </div>
                    </div>
                  </div>
                )
              })}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-brezn-border bg-brezn-panel pt-3">
          <div className="flex gap-2">
            <textarea
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void sendMessage()
                }
              }}
              placeholder={t('dm.placeholder')}
              className="basis-[62%] h-20 resize-none border border-brezn-text p-3 text-base outline-none"
              disabled={sending || showReportField}
            />
            <button
              onClick={sendMessage}
              disabled={sending || !messageText.trim() || showReportField}
              aria-label={t('dm.sendAria')}
              className={`basis-[38%] rounded-lg px-4 py-3 text-sm font-semibold ${buttonBase}`}
            >
              {sending ? '…' : '→'}
            </button>
          </div>
        </div>
      </div>
    </Sheet>
  )
}
