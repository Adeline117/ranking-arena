'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  type Language,
  translations,
  loadTranslations,
  onTranslationsReady,
  getInitialQuizLanguage,
} from './i18n'

/**
 * Quiz-scoped translation hook for the lightweight quiz shell (no site
 * LanguageProvider). SSR and first paint render English; after mount the
 * visitor's site-wide language is adopted (same rule as the questions page).
 */
export function useQuizT(): { lang: Language; t: (key: string) => string } {
  const [lang, setLang] = useState<Language>('en')
  const [, bump] = useState(0)

  useEffect(() => {
    const unsub = onTranslationsReady(() => bump((v) => v + 1))
    const siteLang = getInitialQuizLanguage()
    if (siteLang !== 'en') {
      loadTranslations(siteLang).then(() => setLang(siteLang))
    }
    return unsub
  }, [])

  const t = useCallback(
    (key: string): string => translations[lang]?.[key] ?? translations.en[key] ?? key,
    [lang]
  )
  return { lang, t }
}
