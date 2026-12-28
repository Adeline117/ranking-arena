import { useState, useEffect, useCallback } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { SECTION_IDS, type SectionId } from '../components/shared'

// Sections reachable by link but not listed in the side nav.
const DEEP_LINK_ONLY_IDS = ['subscription']
const DEEP_LINK_POLL_MS = 100
const DEEP_LINK_MAX_TRIES = 100

/**
 * Hook to manage active section state for settings page.
 * Handles URL param sync and scroll-based detection.
 */
export function useActiveSection() {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const [activeSection, setActiveSection] = useState<SectionId>('profile')

  // Sync from URL param. Sections render only after the profile loads, so keep
  // looking for the target instead of trying once (#1696: deep links stayed at
  // the top of the page).
  useEffect(() => {
    const section = searchParams.get('section')
    if (!section) return
    const isNavSection = (SECTION_IDS as string[]).includes(section)
    if (!isNavSection && !DEEP_LINK_ONLY_IDS.includes(section)) return
    if (isNavSection) setActiveSection(section as SectionId)
    let tries = 0
    const timer = window.setInterval(() => {
      tries += 1
      const target = document.getElementById(section)
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' })
      if (target || tries >= DEEP_LINK_MAX_TRIES) window.clearInterval(timer)
    }, DEEP_LINK_POLL_MS)
    return () => window.clearInterval(timer)
  }, [searchParams])

  // Scroll-based active section detection
  useEffect(() => {
    const handleScroll = () => {
      // Bottom clamp: when the page is scrolled to (or within a couple px of) the
      // very bottom, the last section may still start below scrollY+120 — the
      // reverse loop would then pick the previous section forever. Force-select
      // the last section instead (also fixes ?section=<last> deep links).
      if (
        Math.ceil(window.innerHeight + window.scrollY) >=
        document.documentElement.scrollHeight - 2
      ) {
        setActiveSection(SECTION_IDS[SECTION_IDS.length - 1])
        return
      }
      const sections = SECTION_IDS.map((id) => document.getElementById(id))
      const scrollTop = window.scrollY + 120
      for (let i = sections.length - 1; i >= 0; i--) {
        const section = sections[i]
        if (section && section.offsetTop <= scrollTop) {
          setActiveSection(SECTION_IDS[i])
          break
        }
      }
    }
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  const scrollToSection = useCallback(
    (sectionId: SectionId) => {
      setActiveSection(sectionId)

      const params = new URLSearchParams(searchParams.toString())
      if (params.get('section') !== sectionId) {
        params.set('section', sectionId)
        const query = params.toString()
        router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
      }

      document.getElementById(sectionId)?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
    },
    [pathname, router, searchParams]
  )

  return { activeSection, setActiveSection, scrollToSection }
}
