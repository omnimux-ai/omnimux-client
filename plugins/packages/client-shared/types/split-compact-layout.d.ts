export declare const SPLIT_COMPACT_ATTR: 'data-omnimux-split-compact'
export declare const SPLIT_COMPACT_MAX_COLUMN_PX: number
export declare const RIGHT_SIDEBAR_MIN_VISIBLE_PX: number
export declare const RIGHTBAR_COLLAPSED_ATTR: 'data-rightbar-collapsed'
export declare const RIGHT_SIDEBAR_SELECTORS: readonly string[]
export declare const CONVERSATION_COLUMN_SELECTORS: readonly string[]

export interface SplitCompactSignals {
  sidebarState: 'expanded' | 'collapsed' | 'unknown'
  sidebarExpanded: boolean
  sidebarCollapsed: boolean
  compactDensity: boolean
  columnWidth: number
  narrowColumn: boolean
  splitCompact: boolean
}

export declare function elementWidth(node: Element | null | undefined): number
export declare function findRightSidebarRoot(doc?: Document): Element | null
export declare function readRightSidebarState(doc?: Document): 'expanded' | 'collapsed' | 'unknown'
export declare function isRightSidebarExpanded(doc?: Document): boolean
export declare function findConversationColumn(doc?: Document): Element | null
export declare function readConversationColumnWidth(doc?: Document): number
export declare function readSplitCompactSignals(doc?: Document): SplitCompactSignals
export declare function isSplitOrCompactLayout(doc?: Document): boolean
export declare function getSplitCompactSnapshot(): boolean
export declare function getRightSidebarCollapsedSnapshot(): boolean
export declare function subscribeSplitCompactLayout(listener: () => void): () => void
export declare function resetSplitCompactLayoutForTests(): void
