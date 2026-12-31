import { useTranslation } from 'react-i18next'
import { buttonBase } from '../lib/buttonStyles'

export function BlockUserButton(props: {
  onClick: () => void
  disabled?: boolean
  /** Icon-only control used on thread replies. */
  compact?: boolean
  busy?: boolean
}) {
  const { t } = useTranslation()
  const { onClick, disabled, compact = false, busy = false } = props
  const iconSize = compact ? 12 : 14
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={t('thread.blockUserAria')}
      title={t('thread.blockUserTitle')}
      className={
        compact
          ? `flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${buttonBase}`
          : `flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold ${buttonBase}`
      }
    >
      <svg
        viewBox="0 0 24 24"
        width={iconSize}
        height={iconSize}
        aria-hidden="true"
        className="opacity-90"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="10" />
        <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
      </svg>
      {compact ? null : <span>{busy ? '…' : t('thread.block')}</span>}
    </button>
  )
}
