export declare const COMPOSER_COMPACT_ATTR: 'data-omnimux-composer-density'
export declare const INLINE_DENSITY: 'data-omnimux-inline-density'
export declare const INLINE_GEOMETRY_PROPERTIES: readonly ['width', 'max-width', 'margin-left', 'margin-right', 'left']
export declare const COMPOSER_MENU_MIN_BELOW_PX: 160

export interface ComposerMenuPlacementOptions {
  minSpaceBelow?: number
}

export interface ComposerPopoverVerticalOptions {
  gap?: number
  edgeMargin?: number
  maxHeight?: number
  minHeight?: number
  minSpaceBelow?: number
  aboveAnchorTop?: number | null
  belowAnchorBottom?: number | null
  measuredHeight?: number
}

export interface ComposerPopoverVerticalResult {
  placement: 'top' | 'bottom'
  top: number | null
  topForHeight?: number
  bottom: number | null
  maxHeight: number
  availAbove: number
  availBelow: number
}

export declare function resolveComposerCard(anchorOrCard: Element | null | undefined, doc?: Document | null): Element | null
export declare function isComposerTopSeated(card: Element | null | undefined, doc?: Document | null, win?: Window | null): boolean
export declare function shouldOpenComposerMenuBelow(anchorOrCard: Element | null | undefined, win?: Window | null, options?: ComposerMenuPlacementOptions): boolean
export declare function computeComposerPopoverVertical(anchorOrCard: Element | null | undefined, win?: Window | null, options?: ComposerPopoverVerticalOptions): ComposerPopoverVerticalResult | null

export declare function getInlineCardOverrides(): Map<Element, Array<[string, string, string]>>
export declare function restoreInlineCard(card: Element, saved: Array<[string, string, string]>): void
export declare function inlineContentWidth(node: Element, win: Window): number
export declare function releaseInlineComposerGeometry(card: Element): void
export declare function measureInlineComposerDemand(card: Element): number
