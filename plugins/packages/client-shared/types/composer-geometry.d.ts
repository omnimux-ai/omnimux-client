export declare const COMPOSER_COMPACT_ATTR: 'data-omnimux-composer-density'
export declare const INLINE_DENSITY: 'data-omnimux-inline-density'
export declare const INLINE_GEOMETRY_PROPERTIES: readonly ['width', 'max-width', 'margin-left', 'margin-right', 'left']

export declare function getInlineCardOverrides(): Map<Element, Array<[string, string, string]>>
export declare function restoreInlineCard(card: Element, saved: Array<[string, string, string]>): void
export declare function inlineContentWidth(node: Element, win: Window): number
export declare function releaseInlineComposerGeometry(card: Element): void
export declare function measureInlineComposerDemand(card: Element): number
