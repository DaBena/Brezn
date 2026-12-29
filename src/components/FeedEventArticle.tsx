import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Event } from '../lib/nostrPrimitives'
import type { Profile } from '../hooks/useProfiles'
import type { BreznNostrClient } from '../lib/nostrClient'
import type { ApproxDistanceInfo } from '../lib/geo'
import { buttonBase, reactionButtonClasses } from '../lib/buttonStyles'
import { feedListPostCardClass, feedListPostDeletedClass } from '../lib/uiClasses'
import { formatEventCardTimestamp } from '../lib/nostrUtils'
import { PostContent } from './PostContent'
import { Nip52EventContent } from './Nip52EventContent'
import { isNip52CalendarKind } from '../lib/nip52'
import { PostIdentity } from './PostIdentity'
import { HeartIcon } from './HeartIcon'
import { DistanceLabel } from './DistanceLabel'

const OPEN_MOVE_MAX_PX = 10

export type FeedEventArticleProps =
  | {
      variant: 'feed'
      evt: Event
      isDeleted: boolean
      contentPreview: string
      profilesByPubkey: Map<string, Profile>
      distance?: ApproxDistanceInfo | null
      client: BreznNostrClient
      onOpenThread: (evt: Event) => void
      onOpenProfile?: (pubkey: string) => void
    }
  | {
      variant: 'profile'
      evt: Event
      isDeleted: boolean
      contentPreview: string
      distance?: ApproxDistanceInfo | null
      client: BreznNostrClient
      reactionsByNoteId: Record<string, { total: number; viewerReacted: boolean }>
      canReact: boolean
      onReact: (evt: Event) => void
      onOpenThread: (evt: Event) => void
      onOpenProfile?: (pubkey: string) => void
    }

function displayNameFromTags(evt: Event): string | undefined {
  return evt.tags.find((t) => t[0] === 'n')?.[1]
}

function EventCardBody(props: {
  evt: Event
  contentPreview: string
  client: BreznNostrClient
  onOpenThread: (evt: Event) => void
  onOpenProfile?: (pubkey: string) => void
}) {
  const { evt, contentPreview, client, onOpenThread, onOpenProfile } = props
  return (
    <div className="mt-2 min-w-0 max-w-full">
      {isNip52CalendarKind(evt.kind) ? (
        <Nip52EventContent evt={evt} interactive />
      ) : (
        <PostContent
          content={contentPreview}
          tags={evt.tags}
          interactive
          compact
          client={client}
          onOpenThread={onOpenThread}
          onOpenProfile={onOpenProfile}
        />
      )}
    </div>
  )
}

export function FeedEventArticle(props: FeedEventArticleProps) {
  const { t } = useTranslation()
  const { evt, isDeleted, contentPreview, distance, onOpenThread, client } = props
  const ts = formatEventCardTimestamp(evt.created_at)
  const dist = distance ? <DistanceLabel info={distance} /> : null
  const pressStartRef = useRef<{ x: number; y: number } | null>(null)

  const rememberPress = (e: PointerEvent<HTMLElement>) => {
    pressStartRef.current = { x: e.clientX, y: e.clientY }
  }

  const openFromClick = (e: MouseEvent<HTMLElement>) => {
    const start = pressStartRef.current
    pressStartRef.current = null
    if (
      start &&
      (Math.abs(e.clientX - start.x) > OPEN_MOVE_MAX_PX ||
        Math.abs(e.clientY - start.y) > OPEN_MOVE_MAX_PX)
    ) {
      return
    }
    onOpenThread(evt)
  }

  const openKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpenThread(evt)
    }
  }

  if (isDeleted) {
    return (
      <article className={feedListPostDeletedClass} aria-label={t('feedArticle.deletedAria')}>
        <div className="text-[11px] font-medium text-brezn-muted">{t('feedArticle.deleted')}</div>
        {props.variant === 'feed' ? (
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <PostIdentity
                pubkey={evt.pubkey}
                profile={props.profilesByPubkey.get(evt.pubkey)}
                displayNameOverride={displayNameFromTags(evt)}
              />
            </div>
            <div className="shrink-0 text-[11px] text-brezn-text">
              {ts}
              {dist}
            </div>
          </div>
        ) : (
          <div className="mt-1 text-[11px] text-brezn-text">
            {ts}
            {dist}
          </div>
        )}
        <EventCardBody
          evt={evt}
          contentPreview={contentPreview}
          client={client}
          onOpenThread={onOpenThread}
          onOpenProfile={props.onOpenProfile}
        />
      </article>
    )
  }

  if (props.variant === 'feed') {
    return (
      <article
        role="button"
        tabIndex={0}
        onPointerDown={rememberPress}
        onClick={openFromClick}
        onKeyDown={openKeyDown}
        className={feedListPostCardClass}
        data-testid="feed-post"
        aria-label={t('feedArticle.openPost')}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <PostIdentity
              pubkey={evt.pubkey}
              profile={props.profilesByPubkey.get(evt.pubkey)}
              displayNameOverride={displayNameFromTags(evt)}
            />
          </div>
          <div className="shrink-0 text-[11px] text-brezn-text">
            {ts}
            {dist}
          </div>
        </div>
        <EventCardBody
          evt={evt}
          contentPreview={contentPreview}
          client={client}
          onOpenThread={onOpenThread}
          onOpenProfile={props.onOpenProfile}
        />
      </article>
    )
  }

  const { reactionsByNoteId, canReact, onReact } = props
  return (
    <article
      role="button"
      tabIndex={0}
      onPointerDown={rememberPress}
      onClick={openFromClick}
      onKeyDown={openKeyDown}
      className={feedListPostCardClass}
      aria-label={t('feedArticle.openPost')}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="shrink-0 text-[11px] text-brezn-text">
          {ts}
          {dist}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onReact(evt)
          }}
          disabled={!canReact || Boolean(reactionsByNoteId[evt.id]?.viewerReacted)}
          className={reactionButtonClasses(
            Boolean(reactionsByNoteId[evt.id]?.viewerReacted),
            canReact,
          )}
          aria-label={
            reactionsByNoteId[evt.id]?.total
              ? t('feedArticle.sendReactionCount', { count: reactionsByNoteId[evt.id]?.total ?? 0 })
              : t('feedArticle.sendReaction')
          }
        >
          <HeartIcon liked={Boolean(reactionsByNoteId[evt.id]?.viewerReacted)} />
          <span className="font-mono">{reactionsByNoteId[evt.id]?.total ?? 0}</span>
        </button>
      </div>
      <EventCardBody
        evt={evt}
        contentPreview={contentPreview}
        client={client}
        onOpenThread={onOpenThread}
        onOpenProfile={props.onOpenProfile}
      />
    </article>
  )
}

export function LoadOlderPostsButton(props: {
  onClick: () => void
  /** True while fetching the next page from relays (button disabled). */
  loading?: boolean
  /** Wrap in `div.mt-3` (main feed layout). */
  wrapWithMargin?: boolean
}) {
  const { t } = useTranslation()
  const { onClick, loading, wrapWithMargin } = props
  const btn = (
    <button
      type="button"
      onClick={onClick}
      disabled={Boolean(loading)}
      className={`w-full rounded-lg px-3 py-2 text-sm font-semibold ${buttonBase}`}
    >
      {loading ? t('feedArticle.loading') : t('feedArticle.loadOlder')}
    </button>
  )
  if (wrapWithMargin) return <div className="mt-3">{btn}</div>
  return btn
}
