import { useTranslation } from 'react-i18next'
import { reactionButtonClasses } from '../lib/buttonStyles'
import { HeartIcon } from './HeartIcon'

export function ReactionButton(props: {
  total: number
  viewerReacted: boolean
  canReact: boolean
  onReact: () => void
  className?: string
}) {
  const { t } = useTranslation()
  const { total, viewerReacted, canReact, onReact, className } = props
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onReact()
      }}
      disabled={!canReact || viewerReacted}
      className={
        className
          ? `${className} ${reactionButtonClasses(viewerReacted, canReact)}`
          : reactionButtonClasses(viewerReacted, canReact)
      }
      aria-label={
        total ? t('feedArticle.sendReactionCount', { count: total }) : t('feedArticle.sendReaction')
      }
    >
      <HeartIcon liked={viewerReacted} />
      <span className="font-mono">{total}</span>
    </button>
  )
}
