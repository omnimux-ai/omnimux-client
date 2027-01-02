import { targetBuild } from './vite.shared.ts'

/**
 * X/Twitter MAIN-world passive video-variant observer: standalone content script
 * injected at `document_start` to capture X's own GraphQL/SSR video variants.
 */
export default targetBuild('src/content/capture/x-media-main.ts', 'iife', 'x-media-main.js', false)
