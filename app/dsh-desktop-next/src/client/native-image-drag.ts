/** Leave file handoff to the authorized Desktop drag, including for images in an open shadow tree. */
export function installNativeImageDragGuard(): () => void {
  const onDragStart = (event: DragEvent): void => {
    if (event.defaultPrevented || !(event.composedPath()[0] instanceof HTMLImageElement)) return
    if (Array.from(event.dataTransfer?.items ?? []).some(item => item.kind === 'file')) event.preventDefault()
  }
  // React's prepared native drag runs first and cancels the browser's default action itself.
  window.addEventListener('dragstart', onDragStart)
  return () => window.removeEventListener('dragstart', onDragStart)
}
