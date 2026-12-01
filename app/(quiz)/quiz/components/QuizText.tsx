'use client'

import { useQuizT } from '../useQuizT'

/** Renders one quiz dictionary entry in the visitor's language. */
export default function QuizText({ k }: { k: string }) {
  const { t } = useQuizT()
  return <>{t(k)}</>
}
