/**
 * Category-specific explanation rendered inside `sidebar.right.tab.document.unpreviewable`
 * beside DSH's native external-open button for remaining unpreviewable binaries.
 * @module omnimux-viewer/sidebar/SidebarUnpreviewableNote
 */

import type { ReactNode } from 'react'
import { binaryCategoryOf } from './address.ts'

export interface SidebarUnpreviewableNoteProps {
  readonly absolutePath: string
  readonly t: (key: string) => string
}

const CATEGORY_KEY_MAP: Readonly<Record<string, string>> = {
  executable: 'sidebar.unpreviewable.executable',
  diskImage: 'sidebar.unpreviewable.diskImage',
  design: 'sidebar.unpreviewable.design',
  iwork: 'sidebar.unpreviewable.iwork',
  fontLegacy: 'sidebar.unpreviewable.fontLegacy',
}

export function SidebarUnpreviewableNote({ absolutePath, t }: SidebarUnpreviewableNoteProps): ReactNode {
  const category = binaryCategoryOf(absolutePath)
  const key = category ? CATEGORY_KEY_MAP[category] : undefined
  if (!key) return null
  return (
    <p className="omxsv-unpreviewableNote" data-omxsv-unpreviewable-category={category}>
      {t(key)}
    </p>
  )
}
