/** Settings types shared by the desktop renderer and its native adapter. */

/** Launcher-supported plugin market implementations. */
export type DesktopMarketProvider = 'disabled' | 'community-market' | 'dsh-market'

/** Safe profile projection returned to the renderer. */
export interface DesktopProfileView {
  readonly name: string
  readonly exists: boolean
  readonly webCapable: boolean
  readonly selectable: boolean
  readonly deletable: boolean
}

/** Market selection fixed for the running generation. */
export interface DesktopMarketView {
  readonly requested: DesktopMarketProvider
  readonly effective: DesktopMarketProvider
  readonly legacyDefaulted: boolean
}

/** Authenticated ordinary-browser URLs for the running Desktop generation. */
export type DesktopLanState = 'inactive' | 'starting' | 'ready' | 'failed'

/** Authenticated browser URLs and live LAN HTTPS edge state. */
export interface DesktopWebView {
  readonly localUrl: string
  readonly lanUrls: readonly string[]
  readonly lanState: DesktopLanState
  readonly lanError: string | null
  readonly lanCaFingerprint: string | null
  readonly lanCaUrls: readonly string[]
}

/** Complete launcher-owned settings projection. */
export interface DesktopSettingsView {
  readonly current: string
  readonly profiles: readonly DesktopProfileView[]
  readonly aa?: { readonly requested: boolean; readonly effective: boolean }
  readonly market: DesktopMarketView
  readonly web: DesktopWebView
}

/** A persisted selection that requires a new Desktop generation. */
export interface DesktopRestartAcceptance {
  readonly accepted: true
  readonly restartRequired: boolean
}

/** Browser operations consumed by the Desktop settings section. */
export interface DesktopSettingsApi {
  read(): Promise<DesktopSettingsView>
  createProfile(name: string): Promise<DesktopSettingsView>
  selectProfile(name: string): Promise<DesktopRestartAcceptance>
  deleteProfile(name: string): Promise<DesktopSettingsView>
  selectAa?(enabled: boolean): Promise<DesktopRestartAcceptance>
  selectMarket(provider: DesktopMarketProvider): Promise<DesktopRestartAcceptance>
  /** Optional native actions for individual browser login URLs. */
  openBrowser?(url: string): Promise<void>
  copyBrowser?(url: string): Promise<void>
  openTerminal(): Promise<void>
  restart(): Promise<void>
  restartToRecovery(): Promise<void>
  reloadRenderer(): Promise<void>
  toggleDeveloperTools(): Promise<void>
  checkForUpdates(): Promise<void>
  exportDiagnostics(): Promise<void>
}
