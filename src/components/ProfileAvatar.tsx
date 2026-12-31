import { useState } from 'react'

function AvatarPlaceholder({ iconSize }: { iconSize: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={iconSize}
      height={iconSize}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="text-brezn-text"
      aria-hidden="true"
    >
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  )
}

/** Round profile picture with a person-icon fallback when the URL is missing or fails. */
export function ProfileAvatar(props: {
  src: string | null
  className: string
  iconSize: number
  alt?: string
}) {
  const { src, className, iconSize, alt = '' } = props
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = Boolean(src) && failedSrc !== src

  if (showImage && src) {
    return (
      <img
        src={src}
        alt={alt}
        referrerPolicy="no-referrer"
        className={`${className} object-cover`}
        onError={() => setFailedSrc(src)}
      />
    )
  }

  return (
    <span
      className={`${className} flex items-center justify-center`}
      aria-hidden={alt ? undefined : true}
    >
      <AvatarPlaceholder iconSize={iconSize} />
    </span>
  )
}
