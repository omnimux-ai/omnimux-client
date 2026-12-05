import { lazy, Suspense, useState } from 'react'

export class OpenReelLoadError extends Error {}

const OpenReelApp = lazy(() => import('./openreel/web/App.tsx').catch(error => {
  throw new OpenReelLoadError(error instanceof Error ? error.message : String(error), { cause: error })
}))

export function OpenReelEditor({ active, fallback, ...props }) {
  const [wasActive, setWasActive] = useState(false)
  if (active && !wasActive) setWasActive(true)
  if (!active && !wasActive) return null

  return (
    <Suspense fallback={fallback}>
      <OpenReelApp active={active} {...props} />
    </Suspense>
  )
}
