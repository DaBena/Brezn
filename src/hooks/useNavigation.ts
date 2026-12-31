import { useEffect, useRef, useState } from 'react'

export function useNavigation() {
  const [showNav, setShowNav] = useState(true)
  const lastScrollY = useRef(0)

  useEffect(() => {
    let rafId = 0
    const apply = () => {
      rafId = 0
      const currentScrollY = window.scrollY
      const next = currentScrollY < 10 ? true : currentScrollY > lastScrollY.current ? false : true
      lastScrollY.current = currentScrollY
      setShowNav((prev) => (prev === next ? prev : next))
    }
    const handleScroll = () => {
      if (rafId) return
      rafId = window.requestAnimationFrame(apply)
    }

    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', handleScroll)
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [])

  return {
    showNav,
  }
}
