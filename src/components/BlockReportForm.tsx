import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { nip19 } from '../lib/nostrPrimitives'
import { buttonBase } from '../lib/buttonStyles'
import { shortNpub } from '../lib/nostrUtils'

export function BlockReportForm(props: {
  pubkey: string
  reason: string
  onReasonChange: (value: string) => void
  onConfirm: () => void
  onCancel: () => void
  blocking: boolean
  isOffline: boolean
  framed?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const {
    pubkey,
    reason,
    onReasonChange,
    onConfirm,
    onCancel,
    blocking,
    isOffline,
    framed = false,
    className,
  } = props
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    textareaRef.current?.focus()
  }, [])

  const body = (
    <>
      <div className="text-xs font-semibold text-brezn-muted">
        {t('thread.blockHeading', { label: shortNpub(nip19.npubEncode(pubkey), 8, 4) })}
      </div>
      <div className="text-xs text-brezn-text">{t('thread.reportHint')}</div>
      <textarea
        ref={textareaRef}
        value={reason}
        onChange={(e) => onReasonChange(e.target.value)}
        placeholder={t('thread.reportReason')}
        className="w-full min-h-[80px] resize-none border border-brezn-text p-2 text-base outline-none"
        disabled={blocking || isOffline}
      />
      <div className="flex justify-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={blocking}
          className={`w-1/2 rounded-xl px-3 py-2 text-xs font-semibold ${buttonBase}`}
        >
          {t('thread.cancel')}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={blocking || isOffline}
          className={`w-1/2 rounded-xl px-3 py-2 text-xs font-semibold ${buttonBase}`}
        >
          {blocking ? t('thread.blocking') : t('thread.block')}
        </button>
      </div>
    </>
  )

  if (framed) {
    return (
      <div
        className={`space-y-2 rounded-lg border border-brezn-border bg-brezn-panel p-3${className ? ` ${className}` : ''}`}
      >
        {body}
      </div>
    )
  }
  return <div className="space-y-2">{body}</div>
}
