/**
 * Native quit confirmation; quitting proceeds silently only when the Host reports nothing to interrupt.
 * Ported from upstream Desktop (`apps/desktop/src/quit-confirmation.ts`). Desktop also quits to restart
 * and to install an update, so each decision names what it leads to; the explanation, the inspection
 * and the box are upstream's.
 */

import type { MessageBoxOptions, MessageBoxReturnValue, NativeImage } from 'electron'
import type { DesktopQuitInspection } from './host-process.ts'
import type { DesktopLocale, DesktopMessages } from './menu-locale.ts'

/** Locale key of the explanation shown before quitting, or none when quitting interrupts nothing. */
export type DesktopQuitPrompt = Extract<keyof DesktopMessages, 'quitActiveTasks' | 'quitScheduledTasks' | 'quitActiveAndScheduledTasks'
  | 'updateScheduledTasks' | 'updateActiveAndScheduledTasks'> | undefined

/** What an approved quit leads to: the app ends, starts again, or hands over to the update installer. */
export type DesktopQuitAction = 'quit' | 'restart' | 'update'

/** The question and the approving button of each action. */
const ACTION_COPY = {
  quit: { message: 'quitTitle', button: 'quit' },
  restart: { message: 'quitAndRestartTitle', button: 'quitAndRestart' },
  update: { message: 'installAndRestartTitle', button: 'installAndRestart' },
} as const satisfies Record<DesktopQuitAction, { readonly message: keyof DesktopMessages; readonly button: keyof DesktopMessages }>

/**
 * Choose the confirmation copy for one inspection result.
 * @param inspection - Host answer, or `unknown` when the inspection failed or missed its deadline.
 * @param action - An update can interrupt a scheduled task that starts during staging.
 * @returns the explanation key; an unknown state warns about running tasks rather than quitting silently.
 */
export function resolveDesktopQuitPrompt(inspection: DesktopQuitInspection | 'unknown', action: DesktopQuitAction = 'quit'): DesktopQuitPrompt {
  if (inspection === 'unknown') return 'quitActiveTasks'
  if (action === 'update' && inspection.scheduledTasks) {
    return inspection.activeTasks ? 'updateActiveAndScheduledTasks' : 'updateScheduledTasks'
  }
  if (inspection.activeTasks && inspection.scheduledTasks) return 'quitActiveAndScheduledTasks'
  if (inspection.activeTasks) return 'quitActiveTasks'
  if (inspection.scheduledTasks) return 'quitScheduledTasks'
  return undefined
}

/** Main-process collaborators of the confirmation. */
export interface DesktopQuitConfirmationOptions {
  readonly locale: () => DesktopLocale
  /** Start one Host inspection; undefined while no Host is ready, when nothing can be running and the quit proceeds. */
  readonly inspect: (action: DesktopQuitAction) => Promise<DesktopQuitInspection> | undefined
  /** Native message box without an owner window: hidden windows stay hidden and the box comes to the front. */
  readonly show: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>
  /** Bring the open confirmation to the front when quit is requested again while it is open. */
  readonly focus: () => void
  readonly platform?: NodeJS.Platform
  /**
   * Application icon for the Windows task dialog, read when the box opens so it shows the app icon chosen
   * at that moment; macOS composes the app icon onto its warning icon itself.
   */
  readonly icon?: () => NativeImage | undefined
}

/** One quit decision at a time. Only requests for that action join an open confirmation. */
export class DesktopQuitConfirmation {
  private pending: { action: DesktopQuitAction; result: Promise<boolean> } | undefined
  private disposed = false

  /** @param options - Locale, inspection, and native dialog collaborators. */
  constructor(private readonly options: DesktopQuitConfirmationOptions) {}

  /**
   * Decide whether the quit may proceed. The inspection runs once per decision; work that starts or ends
   * while the confirmation is open does not change its copy, and approval never re-inspects.
   * @param action - What the approved quit leads to.
   * @param showConfirmation - Optional dialog for work the caller has already inspected.
   * @returns Whether this action was approved. A different action must wait and ask separately.
   */
  confirm(action: DesktopQuitAction = 'quit', showConfirmation?: () => Promise<boolean>): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    if (this.pending !== undefined) {
      this.options.focus()
      return this.pending.action === action ? this.pending.result : Promise.resolve(false)
    }
    const result = (showConfirmation?.() ?? this.decide(action))
      .then(approved => approved && !this.disposed)
      .finally(() => { if (this.pending?.result === result) this.pending = undefined })
    this.pending = { action, result }
    return result
  }

  /**
   * The application is quitting through a path that does not ask: a pending decision resolves to
   * false without opening a box, and later requests do the same. An already open native box has no
   * close API and disappears with the process.
   */
  dispose(): void { this.disposed = true }

  private async decide(action: DesktopQuitAction): Promise<boolean> {
    const inspection = this.options.inspect(action)
    if (inspection === undefined) return true
    const prompt = resolveDesktopQuitPrompt(await inspection.catch((error: unknown) => {
      console.warn('desktop quit: task inspection unavailable', error)
      return 'unknown' as const
    }), action)
    if (this.disposed) return false
    if (prompt === undefined) return true
    const { messages } = this.options.locale()
    const windows = (this.options.platform ?? process.platform) === 'win32'
    const icon = windows ? this.options.icon?.() : undefined
    const copy = ACTION_COPY[action]
    // Button order follows each platform: macOS lays buttons out right-to-left from index 0, so
    // "Quit" sits right of "Cancel"; the Windows task dialog keeps array order, "Quit" left of "Cancel".
    const result = await this.options.show({
      type: windows ? 'none' : 'warning',
      ...(icon === undefined ? {} : { icon }),
      title: messages.aboutProduct,
      message: messages[copy.message],
      detail: messages[prompt],
      buttons: [messages[copy.button], messages.cancel],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    return result.response === 0
  }
}
