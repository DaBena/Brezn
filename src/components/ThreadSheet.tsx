import { useEffect, useMemo, useState, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { Event } from '../lib/nostrPrimitives'
import { noteShareUrl } from '../lib/noteDeepLink'
import type { BreznNostrClient } from '../lib/nostrClient'
import type { GeoPoint } from '../lib/geo'
import { calculateApproxDistance } from '../lib/geo'
import { buttonBase } from '../lib/buttonStyles'
import { publishReportAndBlock } from '../lib/blockUser'
import { useReplies } from '../hooks/useReplies'
import { useProfiles, type Profile } from '../hooks/useProfiles'
import { useToast } from './ToastContext'
import { Sheet } from './Sheet'
import { PostContent } from './PostContent'
import { Nip52EventContent } from './Nip52EventContent'
import { isNip52CalendarKind } from '../lib/nip52'
import { PostIdentity } from './PostIdentity'
import { DistanceLabel } from './DistanceLabel'
import { feedEventCardPlainText } from '../lib/feedContentPreview'
import { formatEventCardTimestamp } from '../lib/nostrUtils'
import { mergeProfileRecords, nicknameFromEvent } from '../lib/profileMeta'
import { sheetPostCardClass } from '../lib/uiClasses'
import { replyDepthById, replyIndentClass } from '../lib/nip10Thread'
import { BlockReportForm } from './BlockReportForm'
import { BlockUserButton } from './BlockUserButton'
import { ReactionButton } from './ReactionButton'

function PostCard(props: {
  evt: Event
  viewerPoint: GeoPoint | null
  client: BreznNostrClient
  profile?: Profile
  onOpenProfile?: (pubkey: string) => void
  onOpenThread?: (evt: Event) => void
}) {
  const { evt, viewerPoint, profile, onOpenProfile, client, onOpenThread } = props
  const dist = calculateApproxDistance(evt, viewerPoint)
  return (
    <article className={sheetPostCardClass}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <PostIdentity
            pubkey={evt.pubkey}
            profile={profile}
            displayNameOverride={nicknameFromEvent(evt)}
            onClick={onOpenProfile ? () => onOpenProfile(evt.pubkey) : undefined}
            onAvatarClick={onOpenProfile ? () => onOpenProfile(evt.pubkey) : undefined}
            avatarSize="large"
          />
        </div>
        <div className="shrink-0 text-[11px] text-brezn-text">
          {formatEventCardTimestamp(evt.created_at)}
          {dist ? <DistanceLabel info={dist} /> : null}
        </div>
      </div>
      <div className="mt-2">
        {isNip52CalendarKind(evt.kind) ? (
          <Nip52EventContent evt={evt} />
        ) : (
          <PostContent
            content={feedEventCardPlainText(evt)}
            tags={evt.tags}
            linkMedia
            mediaStacked
            client={client}
            onOpenThread={onOpenThread}
            onOpenProfile={onOpenProfile}
          />
        )}
      </div>
    </article>
  )
}

export function ThreadSheet(props: {
  open: boolean
  onClose: () => void
  root: Event
  /** From App (feed + thread root); merged with thread-specific profile fetch. */
  feedProfilesByPubkey: Map<string, Profile>
  client: BreznNostrClient
  mutedTerms: string[]
  blockedPubkeys: string[]
  isOffline: boolean
  viewerPoint: GeoPoint | null
  onPublishReply: (content: string) => Promise<void> | void
  onDelete?: (evt: Event, childOwnEvents?: Event[]) => Promise<void> | void
  onBlockUser?: (pubkey: string) => Promise<void> | void
  reactionsByNoteId: Record<string, { total: number; viewerReacted: boolean }>
  canReact: boolean
  onReact: (evt: Event) => void
  onThreadRepliesChange?: (noteIds: string[]) => void
  onOpenProfile?: (pubkey: string) => void
  onOpenThread?: (evt: Event) => void
  zIndexClassName?: string
}) {
  const {
    open,
    onClose,
    root,
    feedProfilesByPubkey,
    client,
    mutedTerms,
    blockedPubkeys,
    isOffline,
    viewerPoint,
    onPublishReply,
    onDelete,
    onBlockUser,
    reactionsByNoteId,
    canReact,
    onReact,
    onThreadRepliesChange,
    onOpenProfile,
    onOpenThread,
    zIndexClassName,
  } = props
  const { t } = useTranslation()
  const { showToast } = useToast()

  const { replies } = useReplies({
    client,
    rootId: root.id,
    mutedTerms,
    blockedPubkeys,
    isOffline,
  })

  const replyDepths = useMemo(() => replyDepthById(root.id, replies), [root.id, replies])

  useEffect(() => {
    onThreadRepliesChange?.(replies.map((r) => r.id))
  }, [replies, onThreadRepliesChange])

  const replyCount = replies.length

  const allPubkeys = useMemo(
    () => [root.pubkey, ...replies.map((r) => r.pubkey)],
    [root.pubkey, replies],
  )
  const { profilesByPubkey: subProfilesByPubkey } = useProfiles({
    client,
    pubkeys: allPubkeys,
    isOffline,
  })
  const profilesByPubkey = useMemo(() => {
    const out = new Map<string, Profile>()
    for (const pk of allPubkeys) {
      const merged = mergeProfileRecords(subProfilesByPubkey.get(pk), feedProfilesByPubkey.get(pk))
      if (merged) out.set(pk, merged)
    }
    return out
  }, [allPubkeys, subProfilesByPubkey, feedProfilesByPubkey])

  const [text, setText] = useState('')
  const [publishState, setPublishState] = useState<'idle' | 'publishing' | 'error'>('idle')
  const [publishError, setPublishError] = useState<string | null>(null)
  const publishLockRef = useRef(false)

  async function publish() {
    if (publishLockRef.current) return
    const content = text.trim()
    if (!content) return
    if (isOffline) {
      setPublishState('error')
      setPublishError(t('app.offlineComments'))
      return
    }
    publishLockRef.current = true
    setPublishState('publishing')
    setPublishError(null)
    try {
      await onPublishReply(content)
      setText((current) => (current.trim() === content ? '' : current))
      setPublishState('idle')
    } catch (e) {
      setPublishState('error')
      setPublishError(e instanceof Error ? e.message : t('thread.publishFailedFallback'))
    } finally {
      publishLockRef.current = false
    }
  }

  const identity = client.getPublicIdentity()
  const isOwnPost = root.pubkey === identity.pubkey
  const isBlocked = blockedPubkeys.includes(root.pubkey)

  const [deleteState, setDeleteState] = useState<'idle' | 'deleting' | 'error'>('idle')
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [blockState, setBlockState] = useState<'idle' | 'blocking'>('idle')
  const [showReportField, setShowReportField] = useState(false)
  const [reportReason, setReportReason] = useState('')
  const [reportingReplyId, setReportingReplyId] = useState<string | null>(null)
  const [replyReportReason, setReplyReportReason] = useState('')

  // Automatically close thread if the user is blocked
  useEffect(() => {
    if (isBlocked && !isOwnPost) {
      onClose()
    }
  }, [isBlocked, isOwnPost, onClose])

  async function handleDelete() {
    if (!onDelete) return
    if (isOffline) {
      setDeleteState('error')
      setDeleteError(t('app.offlineDelete'))
      return
    }
    setDeleteState('deleting')
    setDeleteError(null)
    try {
      const ownReplies = replies.filter((reply) => reply.pubkey === identity.pubkey)
      await onDelete(root, ownReplies)
      setDeleteState('idle')
      onClose()
    } catch (e) {
      setDeleteState('error')
      setDeleteError(e instanceof Error ? e.message : t('thread.deleteFailed'))
    }
  }

  async function confirmBlock(opts: {
    pubkey: string
    eventId?: string
    reason: string
    closeAfter: boolean
  }) {
    if (!onBlockUser) return
    if (isOffline) {
      showToast(t('thread.offlineBlock'), 'error')
      return
    }

    setBlockState('blocking')
    try {
      await publishReportAndBlock({
        client,
        pubkey: opts.pubkey,
        eventId: opts.eventId,
        reason: opts.reason,
        onBlockUser: async (pubkey) => {
          await onBlockUser(pubkey)
        },
      })
      setBlockState('idle')
      setShowReportField(false)
      setReportReason('')
      setReportingReplyId(null)
      setReplyReportReason('')
      showToast(t('thread.userBlocked'))
      if (opts.closeAfter) onClose()
    } catch (e) {
      setBlockState('idle')
      const msg = e instanceof Error ? e.message : t('thread.blockingFailed')
      showToast(msg, 'error')
    }
  }

  return (
    <Sheet
      open={open}
      ariaLabel={t('thread.srTitle')}
      zIndexClassName={zIndexClassName}
      headerEnd={
        <button
          type="button"
          onClick={() => {
            const href = noteShareUrl(root.id, window.location.href, import.meta.env.BASE_URL)
            void navigator.clipboard.writeText(href).then(
              () => showToast(t('thread.linkCopied')),
              () => showToast(t('thread.linkCopyFailed'), 'error'),
            )
          }}
          className={`rounded-xl px-3 py-2 text-xs font-semibold ${buttonBase}`}
        >
          {t('thread.copyLink')}
        </button>
      }
      titleElement={
        isOwnPost && onDelete ? (
          <button
            type="button"
            onClick={() => void handleDelete()}
            disabled={deleteState === 'deleting' || isOffline}
            aria-label={t('thread.sendDeletionAria')}
            className={`flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold ${buttonBase}`}
          >
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              aria-hidden="true"
              className="opacity-90"
            >
              <path
                fill="currentColor"
                d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"
              />
            </svg>
            <span>
              {deleteState === 'deleting' ? t('thread.deleteSending') : t('thread.delete')}
            </span>
          </button>
        ) : !isOwnPost && onBlockUser && !isBlocked && !showReportField ? (
          <BlockUserButton
            onClick={() => setShowReportField(true)}
            disabled={blockState === 'blocking'}
            busy={blockState === 'blocking'}
          />
        ) : null
      }
      onClose={onClose}
    >
      <div className="space-y-3">
        {deleteState === 'error' && deleteError ? (
          <div className="rounded-lg border border-brezn-border bg-brezn-panel p-3 text-sm text-brezn-error">
            {deleteError}
          </div>
        ) : null}
        {showReportField && !isOwnPost && onBlockUser && !isBlocked ? (
          <BlockReportForm
            pubkey={root.pubkey}
            reason={reportReason}
            onReasonChange={setReportReason}
            onCancel={() => {
              setShowReportField(false)
              setReportReason('')
            }}
            onConfirm={() =>
              void confirmBlock({
                pubkey: root.pubkey,
                eventId: root.id,
                reason: reportReason,
                closeAfter: true,
              })
            }
            blocking={blockState === 'blocking'}
            isOffline={isOffline}
          />
        ) : (
          <div>
            <PostCard
              evt={root}
              viewerPoint={viewerPoint}
              client={client}
              profile={profilesByPubkey.get(root.pubkey)}
              onOpenProfile={onOpenProfile}
              onOpenThread={onOpenThread}
            />
            <div className="mt-3 flex items-center justify-between">
              <div className="text-xs font-semibold text-brezn-muted">
                {t('thread.replies', { count: replyCount })}
              </div>
              <div className="flex items-center gap-2">
                <ReactionButton
                  total={reactionsByNoteId[root.id]?.total ?? 0}
                  viewerReacted={Boolean(reactionsByNoteId[root.id]?.viewerReacted)}
                  canReact={canReact}
                  onReact={() => onReact(root)}
                />
              </div>
            </div>
          </div>
        )}

        {!showReportField ? (
          <>
            <div>
              {isOffline ? (
                <div className="mb-2 text-[11px] text-brezn-muted">{t('thread.offline')}</div>
              ) : null}
              {replies.length ? (
                <div className="space-y-2">
                  {replies.map((r) => {
                    const replyProfile = profilesByPubkey.get(r.pubkey)
                    const isReplyOwnPost = r.pubkey === identity.pubkey
                    const isReplyBlocked = blockedPubkeys.includes(r.pubkey)
                    const isReportingReply = reportingReplyId === r.id
                    const indentClass = replyIndentClass(replyDepths.get(r.id) ?? 0)
                    return (
                      <div key={r.id} className={`space-y-2 ${indentClass}`}>
                        {isReportingReply && !isReplyOwnPost && onBlockUser && !isReplyBlocked ? (
                          <BlockReportForm
                            pubkey={r.pubkey}
                            reason={replyReportReason}
                            onReasonChange={setReplyReportReason}
                            onCancel={() => {
                              setReportingReplyId(null)
                              setReplyReportReason('')
                            }}
                            onConfirm={() =>
                              void confirmBlock({
                                pubkey: r.pubkey,
                                eventId: r.id,
                                reason: replyReportReason,
                                closeAfter: false,
                              })
                            }
                            blocking={blockState === 'blocking'}
                            isOffline={isOffline}
                            framed
                          />
                        ) : (
                          <article className={sheetPostCardClass}>
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-6 min-w-0 flex-1">
                                <PostIdentity
                                  pubkey={r.pubkey}
                                  profile={replyProfile}
                                  displayNameOverride={nicknameFromEvent(r)}
                                  onClick={
                                    onOpenProfile ? () => onOpenProfile(r.pubkey) : undefined
                                  }
                                  onAvatarClick={
                                    onOpenProfile ? () => onOpenProfile(r.pubkey) : undefined
                                  }
                                  avatarSize="large"
                                />
                                {!isReplyOwnPost && onBlockUser && !isReplyBlocked ? (
                                  <BlockUserButton
                                    compact
                                    onClick={() => setReportingReplyId(r.id)}
                                    disabled={blockState === 'blocking' || isOffline}
                                  />
                                ) : null}
                              </div>
                              <span className="shrink-0 text-[11px] text-brezn-text">
                                {formatEventCardTimestamp(r.created_at)}
                                {(() => {
                                  const dist = viewerPoint
                                    ? calculateApproxDistance(r, viewerPoint)
                                    : null
                                  return dist ? <DistanceLabel info={dist} /> : null
                                })()}
                              </span>
                            </div>
                            <div className="mt-2 flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <PostContent
                                  content={r.content}
                                  tags={r.tags}
                                  linkMedia
                                  mediaStacked
                                  client={client}
                                  onOpenThread={onOpenThread}
                                  onOpenProfile={onOpenProfile}
                                />
                              </div>
                              <ReactionButton
                                className="shrink-0"
                                total={reactionsByNoteId[r.id]?.total ?? 0}
                                viewerReacted={Boolean(reactionsByNoteId[r.id]?.viewerReacted)}
                                canReact={canReact}
                                onReact={() => onReact(r)}
                              />
                            </div>
                          </article>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </div>

            <div className="-mx-4 mt-3 bg-brezn-panel px-4 pb-[env(safe-area-inset-bottom)] pt-3">
              <textarea
                data-testid="thread-reply"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={t('thread.replyPlaceholder')}
                className="mt-2 h-24 w-full resize-none border border-brezn-text p-3 text-base outline-none"
                disabled={isOffline}
              />
              {publishState === 'error' && publishError ? (
                <div className="mt-2 text-sm text-brezn-error">{publishError}</div>
              ) : null}
              <div className="mt-2 flex justify-center">
                <button
                  onClick={() => void publish()}
                  disabled={publishState === 'publishing' || !text.trim() || isOffline}
                  className={`w-1/2 rounded-lg px-4 py-3 text-sm font-semibold ${buttonBase}`}
                >
                  {publishState === 'publishing' ? t('thread.replySending') : t('thread.reply')}
                </button>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </Sheet>
  )
}
