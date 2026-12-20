import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { ApproxDistanceInfo } from '../lib/geo'
import { GeohashMap } from './GeohashMap'
import { Sheet } from './Sheet'

type Props = {
  info: ApproxDistanceInfo
}

/**
 * Clickable approximate distance with a north-up bearing arrow.
 * Opens the geohash cell on the in-app map (rectangle, no GPS, no cell pick).
 * Stops click propagation so parent feed cards still open the thread.
 */
export function DistanceLabel({ info }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [mapRelayoutTick, setMapRelayoutTick] = useState(0)

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => setMapRelayoutTick((n) => n + 1), 0)
    return () => window.clearTimeout(timer)
  }, [open])

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setOpen(true)
        }}
        onKeyDown={(e) => e.stopPropagation()}
        aria-label={t('geohashMap.openCellAria', { geohash: info.geohash })}
        className="group ms-1 inline-flex items-center gap-0.5 text-brezn-text"
      >
        {info.bearingDeg != null ? (
          <span
            aria-hidden
            className="inline-block leading-none"
            style={{ transform: `rotate(${info.bearingDeg}deg)` }}
          >
            ↑
          </span>
        ) : null}
        <span className="underline-offset-2 group-hover:underline">{info.text}</span>
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            // React bubbles portal events to the feed card.
            <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <Sheet
                open
                title={info.geohash}
                onClose={() => setOpen(false)}
                zIndexClassName="z-[60]"
                scrollable={false}
              >
                <div className="h-[min(62dvh,calc(100dvh-7rem))] w-full overflow-hidden rounded-lg border border-brezn-border">
                  <GeohashMap
                    geohash={info.geohash}
                    className="h-full w-full"
                    mapRelayoutTick={mapRelayoutTick}
                    fitPublishedCell
                  />
                </div>
              </Sheet>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
