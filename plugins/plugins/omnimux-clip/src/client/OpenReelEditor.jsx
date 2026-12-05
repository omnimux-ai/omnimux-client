import { lazy, Suspense } from 'react'

const OpenReelApp = lazy(() => import('./openreel/web/App.tsx'))

export function OpenReelEditor({ fallback, ...props }) {
  return (
    <Suspense fallback={fallback}>
      <OpenReelApp {...props} />
    </Suspense>
  )
}
