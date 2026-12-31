import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Event } from './lib/nostrPrimitives'
import { ComposerSheet } from './components/ComposerSheet'
import { ConversationsSheet } from './components/ConversationsSheet'
import { DMSheet } from './components/DMSheet'
import { Feed } from './components/Feed'
import { PwaUpdateToast } from './components/PwaUpdateToast'
import { AdblockerWarning } from './components/AdblockerWarning'
import { SettingsSheet } from './components/SettingsSheet'
import { ThreadSheet } from './components/ThreadSheet'
import { ProfileSheet } from './components/ProfileSheet'
import { NavigationBar } from './components/NavigationBar'
import { ComposeButton } from './components/ComposeButton'
import { useToast } from './components/ToastContext'
import { useIdentity } from './hooks/useIdentity'
import { useLocalFeed } from './hooks/useLocalFeed'
import { useNostrClient } from './hooks/useNostrClient'
import { useProfiles } from './hooks/useProfiles'
import { useReactions } from './hooks/useReactions'
import { useAppState } from './hooks/useAppState'
import { useSearch } from './hooks/useSearch'
import { useFollows } from './hooks/useFollows'
import { postGeo5FromFeed } from './lib/feedMapGeo5'
import { useModeration } from './hooks/useModeration'
import { useOptimisticReactions } from './hooks/useOptimisticReactions'
import { useNavigation } from './hooks/useNavigation'
import { publishPost, publishReply, deletePost, deletePosts } from './lib/postService'
import { reactToPost } from './lib/reactionService'
import { loadDeletedNoteIds, addDeletedNoteId } from './lib/deletedNotes'
import { getSavedGeo5 } from './lib/lastLocation'
import { isBreznStorageConsentGranted } from './lib/storage'
import { resolveEventById, resolveThreadRoot } from './lib/eventResolver'
import {
  hasNoteDeepLinkMarker,
  parseNoteDeepLink,
  stripNoteDeepLinkFromHref,
} from './lib/noteDeepLink'
import { NOSTR_KINDS } from './lib/breznNostr'
import { isNip52CalendarKind } from './lib/nip52'

export default function App() {
  const { t } = useTranslation()
  const client = useNostrClient()
  const { identity } = useIdentity(client)
  const { showToast } = useToast()

  const appState = useAppState()
  const moderation = useModeration(client)
  const follows = useFollows(client)

  const navigation = useNavigation()

  const [deletedNoteIds, setDeletedNoteIds] = useState<Set<string>>(
    () => new Set(loadDeletedNoteIds()),
  )
  const blockedPubkeysRef = useRef(moderation.blockedPubkeys)
  const deletedNoteIdsRef = useRef(deletedNoteIds)
  const tRef = useRef(t)
  const showToastRef = useRef(showToast)
  const [threadReplyNoteIds, setThreadReplyNoteIds] = useState<string[]>([])
  const [profileNoteIds, setProfileNoteIds] = useState<string[]>([])
  const threadOpenGenRef = useRef(0)
  const openChatTimeoutRef = useRef<number | null>(null)
  const threadRootId = appState.sheets.thread.root?.id ?? null
  const profilePubkey = appState.sheets.profile.pubkey
  const [frontOverlay, setFrontOverlay] = useState<'profile' | 'thread'>('thread')
  const overlayOpen = Boolean(
    appState.sheets.composer.open ||
    appState.sheets.thread.root ||
    appState.sheets.settings.open ||
    appState.sheets.dm.open ||
    appState.sheets.profile.pubkey,
  )
  const overlayHistoryPushedRef = useRef(false)

  const {
    feedState,
    requestLocationAndLoad,
    setLocationFromGeohash,
    geoCell,
    viewerGeo5, // saved 5-char cell; used when composing geotags + distance
    sortedEvents,
    viewerPoint,
    geohashLength,
    initialTimedOut,
    lastCloseReasons,
    isLoadingMore,
    loadMore,
    isOffline,
    applyGeohashLength,
  } = useLocalFeed({
    client,
    mutedTerms: moderation.mutedTerms,
    blockedPubkeys: moderation.blockedPubkeys,
    followedPubkeys: follows.followedPubkeys,
    deletedNoteIds,
    identityPubkey: identity.pubkey,
  })

  const search = useSearch({
    client,
    sortedEvents,
    isOffline,
    mutedTerms: moderation.mutedTerms,
    blockedPubkeys: moderation.blockedPubkeys,
  })

  const profileSheetPubkey = appState.sheets.profile.pubkey
  const threadRootPubkey = appState.sheets.thread.root?.pubkey ?? null
  const pubkeysForProfiles = useMemo(() => {
    const fromFeed = search.filteredEvents.map((e) => e.pubkey)
    const extra: string[] = [...follows.followedPubkeys, ...search.people.map((p) => p.pubkey)]
    if (profileSheetPubkey) extra.push(profileSheetPubkey)
    if (threadRootPubkey) extra.push(threadRootPubkey)
    return [...fromFeed, ...extra]
  }, [
    search.filteredEvents,
    search.people,
    follows.followedPubkeys,
    profileSheetPubkey,
    threadRootPubkey,
  ])

  const { profilesByPubkey } = useProfiles({ client, pubkeys: pubkeysForProfiles, isOffline })
  const postGeo5 = useMemo(
    () => postGeo5FromFeed(search.filteredEvents, viewerGeo5 ?? ''),
    [search.filteredEvents, viewerGeo5],
  )

  // Feed cards do not show reactions; subscribe only while thread or profile is open.
  const noteIdsForReactions = useMemo(() => {
    const threadIds = threadRootId ? [threadRootId, ...threadReplyNoteIds] : []
    const profileIds = profilePubkey ? profileNoteIds : []
    return [...profileIds, ...threadIds]
  }, [threadRootId, threadReplyNoteIds, profilePubkey, profileNoteIds])

  const { reactionsByNoteId } = useReactions({
    client,
    noteIds: noteIdsForReactions,
    viewerPubkey: identity.pubkey,
    isOffline,
  })

  const optimisticReactions = useOptimisticReactions(reactionsByNoteId)

  // Helper: Check if chat can be opened for a pubkey
  const canOpenChat = (pubkey: string): boolean => {
    return !moderation.blockedPubkeys.includes(pubkey) && pubkey !== identity.pubkey
  }

  // Helper: Open chat with optional sheet closing
  const handleOpenChat = (pubkey: string, closeSheetFirst?: () => void) => {
    if (!canOpenChat(pubkey)) return
    if (closeSheetFirst) {
      closeSheetFirst()
      if (openChatTimeoutRef.current != null) window.clearTimeout(openChatTimeoutRef.current)
      openChatTimeoutRef.current = window.setTimeout(() => {
        openChatTimeoutRef.current = null
        appState.openSheet('dm', { dmTargetPubkey: pubkey })
      }, 100)
    } else {
      appState.openSheet('dm', { dmTargetPubkey: pubkey })
    }
  }

  const handleOpenProfile = useCallback(
    (pubkey: string) => {
      if (moderation.blockedPubkeys.includes(pubkey)) return
      setProfileNoteIds([])
      if (appState.sheets.thread.root) setFrontOverlay('profile')
      appState.openSheet('profile', {
        profilePubkey: pubkey,
        retainThreadWhenOpeningProfile: Boolean(appState.sheets.thread.root),
      })
    },
    [appState, moderation.blockedPubkeys],
  )

  const handleOpenThread = async (
    evt: Event,
    options?: { retainProfileWhenOpeningThread?: boolean; relayHints?: string[] },
  ): Promise<boolean> => {
    const gen = ++threadOpenGenRef.current
    if (blockedPubkeysRef.current.includes(evt.pubkey)) return false
    const root = await resolveThreadRoot(client, evt, { relayHints: options?.relayHints })
    if (gen !== threadOpenGenRef.current) return false
    if (blockedPubkeysRef.current.includes(root.pubkey)) return false
    setThreadReplyNoteIds([])
    setFrontOverlay('thread')
    appState.openSheet('thread', {
      threadRoot: root,
      retainProfileWhenOpeningThread: options?.retainProfileWhenOpeningThread,
    })
    return true
  }
  const handleOpenThreadRef = useRef(handleOpenThread)

  useLayoutEffect(() => {
    blockedPubkeysRef.current = moderation.blockedPubkeys
    deletedNoteIdsRef.current = deletedNoteIds
    tRef.current = t
    showToastRef.current = showToast
    handleOpenThreadRef.current = handleOpenThread
  })

  useEffect(() => {
    const basePath = import.meta.env.BASE_URL
    let cancelled = false

    const clearDeepLink = () => {
      const next = stripNoteDeepLinkFromHref(window.location.href, basePath)
      if (next !== window.location.href) window.history.replaceState(null, '', next)
    }

    const openFromLocation = () => {
      const href = window.location.href
      if (!hasNoteDeepLinkMarker(href, basePath)) return

      const target = parseNoteDeepLink(href, basePath)
      if (!target) {
        clearDeepLink()
        showToastRef.current(tRef.current('app.deepLinkInvalid'), 'error')
        return
      }

      void (async () => {
        const evt = await resolveEventById(client, target.eventId, { relayHints: target.relays })
        if (cancelled) return
        if (!evt) {
          clearDeepLink()
          showToastRef.current(tRef.current('app.deepLinkNotFound'), 'error')
          return
        }
        clearDeepLink()
        if (evt.kind !== NOSTR_KINDS.note && !isNip52CalendarKind(evt.kind)) {
          showToastRef.current(tRef.current('app.deepLinkNotFound'), 'error')
          return
        }
        const blocked = blockedPubkeysRef.current
        const deleted = deletedNoteIdsRef.current
        if (
          blocked.includes(evt.pubkey) ||
          deleted.has(evt.id) ||
          deleted.has(evt.id.toLowerCase())
        ) {
          showToastRef.current(
            blocked.includes(evt.pubkey)
              ? tRef.current('app.deepLinkBlocked')
              : tRef.current('app.deepLinkNotFound'),
            'error',
          )
          return
        }
        const opened = await handleOpenThreadRef.current(evt, { relayHints: target.relays })
        if (!cancelled && !opened) {
          showToastRef.current(tRef.current('app.deepLinkBlocked'), 'error')
        }
      })()
    }

    openFromLocation()
    window.addEventListener('hashchange', openFromLocation)
    return () => {
      cancelled = true
      window.removeEventListener('hashchange', openFromLocation)
    }
    // Landing URL and later hash changes; query links reload the document.
    // Live block/delete/toast values are read from refs.
  }, [client])

  useEffect(() => {
    if (overlayOpen) {
      if (!overlayHistoryPushedRef.current) {
        window.history.pushState({ breznOverlay: true }, '')
        overlayHistoryPushedRef.current = true
      }
      return
    }
    if (!overlayHistoryPushedRef.current) return
    overlayHistoryPushedRef.current = false
    if (window.history.state?.breznOverlay) window.history.back()
  }, [overlayOpen])

  useEffect(() => {
    const onPopState = () => {
      overlayHistoryPushedRef.current = false
      appState.closeAllSheets()
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [appState])

  const handleBlockUser = async (pubkey: string) => {
    const next = [...moderation.blockedPubkeys, pubkey]
    await client.setBlockedPubkeys(next)
    moderation.refreshFromClient()
    follows.refreshFromClient()
  }

  // Handlers using services
  const handlePublishPost = async (content: string, publishGeohash?: string | null) => {
    await publishPost(client, content, viewerGeo5, publishGeohash)
  }

  const handlePublishReply = async (root: Event, content: string) => {
    if (isOffline) {
      throw new Error(t('app.offlineComments'))
    }
    await publishReply(client, root, content)
  }

  const handleDeletePost = async (evt: Event, childOwnEvents?: Event[]) => {
    if (isOffline) throw new Error(t('app.offlineDelete'))
    const toDelete = [evt, ...(childOwnEvents ?? [])]
    if (toDelete.length === 1) {
      await deletePost(client, evt, identity.pubkey)
    } else {
      await deletePosts(client, toDelete, identity.pubkey)
    }
    setDeletedNoteIds((prev) => {
      const next = new Set(prev)
      for (const eventToDelete of toDelete) {
        addDeletedNoteId(eventToDelete.id)
        next.add(eventToDelete.id)
      }
      return next
    })
  }

  const handleReactToPost = async (evt: Event) => {
    if (isOffline) return
    // Check both merged reactions and persisted reacted note IDs
    if (
      optimisticReactions.mergedReactionsByNoteId[evt.id]?.viewerReacted ||
      optimisticReactions.reactedNoteIdsRef.current.has(evt.id)
    )
      return
    // Optimistically prevent double-like while relay echo is pending.
    optimisticReactions.addOptimisticReaction(evt.id)
    await reactToPost(client, evt, (error) => {
      optimisticReactions.removeOptimisticReaction(evt.id)
      showToast(error.message, 'error')
    })
  }

  return (
    <div className="min-h-dvh bg-brezn-bg text-brezn-text">
      <PwaUpdateToast
        serviceWorkerAllowed={Boolean(viewerGeo5 && isBreznStorageConsentGranted())}
      />
      <AdblockerWarning
        serviceWorkerExpected={Boolean(viewerGeo5 && isBreznStorageConsentGranted())}
      />
      <NavigationBar
        showNav={navigation.showNav}
        searchQuery={search.searchQuery}
        onSearchChange={search.setSearchQuery}
        onOpenChat={() => appState.openSheet('dm')}
        onOpenMenu={() => appState.openSheet('settings')}
      />

      <Feed
        client={client}
        feedState={feedState}
        geoCell={geoCell}
        viewerPoint={viewerPoint}
        isOffline={isOffline}
        showCookieNotice={feedState.kind === 'need-location' && viewerGeo5 === null}
        hideLocationMap={appState.sheets.composer.open}
        profilesByPubkey={profilesByPubkey}
        events={search.filteredEvents}
        searchQuery={search.searchQuery}
        initialTimedOut={initialTimedOut}
        lastCloseReasons={lastCloseReasons}
        isLoadingMore={isLoadingMore}
        onRequestLocation={(onFinished) =>
          void requestLocationAndLoad({ forceBrowser: true, onFinished })
        }
        onManualCellSelect={(geo5) => setLocationFromGeohash(geo5, { grantStorageConsent: true })}
        onLoadMore={loadMore}
        onOpenProfile={handleOpenProfile}
        onOpenThread={(evt) => void handleOpenThread(evt)}
        searchPeople={search.people}
        isSearching={search.isSearching}
        hasQuery={search.hasQuery}
        viewerPubkey={identity.pubkey}
        followedPubkeys={follows.followedPubkeys}
        onFollow={follows.follow}
        onUnfollow={follows.unfollow}
      />

      <ComposeButton onClick={() => appState.openSheet('composer')} />

      <ComposerSheet
        open={appState.sheets.composer.open}
        onClose={() => appState.closeSheet('composer')}
        viewerGeo5={viewerGeo5}
        onRequestLocation={(onFinished) =>
          void requestLocationAndLoad({ forceBrowser: true, onFinished })
        }
        onSelectCell={(geo5) =>
          setLocationFromGeohash(geo5, {
            persistGeo: Boolean(getSavedGeo5()),
            grantStorageConsent: true,
          })
        }
        onPublish={handlePublishPost}
        mediaUploadEndpoint={client.getMediaUploadEndpoint()}
        nip98SkHex={() => client.getPrivateIdentity().skHex}
        postGeo5={postGeo5}
      />

      {appState.sheets.profile.pubkey ? (
        <ProfileSheet
          key={profilePubkey}
          open
          zIndexClassName={
            appState.sheets.thread.root && frontOverlay === 'profile' ? 'z-[55]' : undefined
          }
          pubkey={appState.sheets.profile.pubkey}
          cachedProfile={profilesByPubkey.get(appState.sheets.profile.pubkey)}
          client={client}
          viewerPoint={viewerPoint}
          mutedTerms={moderation.mutedTerms}
          blockedPubkeys={moderation.blockedPubkeys}
          isOffline={isOffline}
          reactionsByNoteId={optimisticReactions.mergedReactionsByNoteId}
          canReact={!isOffline}
          onReact={(evt) => void handleReactToPost(evt)}
          onNoteIdsChange={setProfileNoteIds}
          onOpenProfile={handleOpenProfile}
          onOpenThread={(evt) =>
            void handleOpenThread(evt, { retainProfileWhenOpeningThread: true })
          }
          onClose={() => appState.closeSheet('profile')}
          onOpenDM={(() => {
            const pk = appState.sheets.profile.pubkey
            if (!pk || !canOpenChat(pk)) return undefined
            return () => handleOpenChat(pk, () => appState.closeSheet('profile'))
          })()}
          isFollowed={follows.isFollowed(appState.sheets.profile.pubkey)}
          onToggleFollow={
            appState.sheets.profile.pubkey !== identity.pubkey &&
            !moderation.blockedPubkeys.includes(appState.sheets.profile.pubkey)
              ? () => {
                  const pk = appState.sheets.profile.pubkey
                  if (!pk) return
                  if (follows.isFollowed(pk)) follows.unfollow(pk)
                  else follows.follow(pk)
                }
              : undefined
          }
        />
      ) : null}

      {appState.sheets.thread.root ? (
        <ThreadSheet
          key={threadRootId}
          open
          zIndexClassName={
            appState.sheets.profile.pubkey && frontOverlay === 'thread' ? 'z-[55]' : undefined
          }
          root={appState.sheets.thread.root}
          feedProfilesByPubkey={profilesByPubkey}
          client={client}
          mutedTerms={moderation.mutedTerms}
          blockedPubkeys={moderation.blockedPubkeys}
          isOffline={isOffline}
          viewerPoint={viewerPoint}
          onClose={() => appState.closeSheet('thread')}
          onPublishReply={(content) => handlePublishReply(appState.sheets.thread.root!, content)}
          onDelete={(evt) => void handleDeletePost(evt)}
          onBlockUser={handleBlockUser}
          reactionsByNoteId={optimisticReactions.mergedReactionsByNoteId}
          canReact={!isOffline}
          onReact={(evt) => void handleReactToPost(evt)}
          onThreadRepliesChange={setThreadReplyNoteIds}
          onOpenProfile={handleOpenProfile}
          onOpenThread={(evt) => void handleOpenThread(evt)}
        />
      ) : null}

      {appState.sheets.settings.open ? (
        <SettingsSheet
          open
          onClose={() => appState.closeSheet('settings')}
          client={client}
          onModerationChanged={() => {
            moderation.refreshFromClient()
            follows.refreshFromClient()
          }}
          onFollowsChanged={() => follows.refreshFromClient()}
          geohashLength={geohashLength}
          geoCell={geoCell}
          onGeohashLengthChange={applyGeohashLength}
        />
      ) : null}

      {appState.sheets.dm.open && appState.sheets.dm.targetPubkey ? (
        <DMSheet
          open={appState.sheets.dm.open}
          onClose={() => appState.closeSheet('dm')}
          client={client}
          otherPubkey={appState.sheets.dm.targetPubkey}
          mutedTerms={moderation.mutedTerms}
          blockedPubkeys={moderation.blockedPubkeys}
          isOffline={isOffline}
          onOpenProfile={handleOpenProfile}
          onBlockUser={handleBlockUser}
        />
      ) : appState.sheets.dm.open ? (
        <ConversationsSheet
          open={appState.sheets.dm.open}
          onClose={() => appState.closeSheet('dm')}
          client={client}
          mutedTerms={moderation.mutedTerms}
          blockedPubkeys={moderation.blockedPubkeys}
          isOffline={isOffline}
          onOpenProfile={handleOpenProfile}
          onBlockUser={handleBlockUser}
        />
      ) : null}
    </div>
  )
}
