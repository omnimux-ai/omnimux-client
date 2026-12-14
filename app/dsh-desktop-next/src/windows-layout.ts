/** Shared geometry for the Windows main-window caption. */

/** Windows application titlebar height in device-independent pixels. */
export const WINDOWS_TITLEBAR_HEIGHT = 40

/**
 * Windows caption buttons never paint a fill of their own. Upstream fills them
 * with the sidebar color, which matches only the official caption band: full-window
 * surfaces such as the official onboarding and Platform sign-in pages paint that
 * strip in the base background, leaving the buttons a different shade. Transparent
 * buttons show whatever the page paints beneath them, and Electron derives their
 * hover and press tint from the native theme rather than from this fill.
 */
export const WINDOWS_CAPTION_FILL = '#00000000'
