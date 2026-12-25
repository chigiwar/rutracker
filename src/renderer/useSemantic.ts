import { useCallback, useEffect, useState } from 'react'
import type { SemanticStatus } from '../shared/types.ts'

export type Semantic = { status: SemanticStatus | null; start(): void; pause(): void }

/** The search by meaning as the user sees it. The status is null until the database has releases. */
export function useSemantic(hasReleases: boolean, revision: number): Semantic {
  const [status, setStatus] = useState<SemanticStatus | null>(null)
  useEffect(() => window.api.onSemanticStatus(setStatus), [])
  const ask = useCallback(() => void window.api.semanticStatus().then(setStatus, () => {}), [])
  useEffect(() => {
    if (hasReleases) ask()
  }, [hasReleases, revision, ask])
  // If the process has died, asking starts it again.
  const start = useCallback(() => void window.api.semanticStart().catch(ask), [ask])
  const pause = useCallback(() => void window.api.semanticPause().catch(ask), [ask])
  return { status, start, pause }
}
