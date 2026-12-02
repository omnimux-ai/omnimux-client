import type { BridgeState } from '../background/bridge.ts'
import type { UiLocale } from '../i18n.ts'

export interface PanelCopy {
  documentTitle: string
  status: Record<BridgeState, string>
  approval: {
    eyebrow: string
    readTitle: string
    actionTitle: string
    request: string
    origins: string
    unknownOrigin: string
    deny: string
    allowOnce: string
    alwaysAllowReads: string
    trustSession: string
    trustDevToolsSession: string
    readFootnote: string
    actionFootnote: string
  }
  tool: {
    running: string
    complete: string
    inProgress: string
    completed: string
    done: string
    labels: Record<string, string>
    overflow: (shown: string[], total: number) => string
  }
  tabHandoff: {
    eyebrow: string
    assistant: string
    you: string
    unknownTab: string
    closedTab: string
    questionTitle: string
    questionBody: (controlled: string, active: string) => string
    keep: string
    keepAlways: string
    follow: string
    backgroundTitle: (controlled: string) => string
    backgroundBody: (active: string) => string
    pinnedBody: (active: string) => string
    askAgain: string
    followCurrent: string
    lostTitle: string
    lostBody: string
    useCurrent: string
  }
  question: {
    eyebrow: string
    title: string
    customAlternative: string
    customAnswer: string
    dismiss: string
    answer: string
    answering: string
    alreadyAnswered: string
    answerRejected: string
  }
  settings: {
    back: string
    eyebrow: string
    title: string
    bridgeAddress: string
    bridgeHelp: string
    bridgePlaceholder: string
    tokenHelp: string
    tokenPlaceholder: string
    pageSharing: string
    pageSharingHelp: string
    sharingAuto: string
    sharingAsk: string
    sharingOff: string
    unrestrictedBrowserAccess: string
    unrestrictedBrowserAccessHelp: string
    devtoolsEnabled: string
    devtoolsEnabledHelp: string
    devtoolsWarning: string
    devtoolsUnsupported: string
    devtoolsAttached: (tabId?: number) => string
    devtoolsDetached: string
    language: string
    languageHelp: string
    languageFollowDsh: string
    languageZh: string
    languageEn: string
    approvalNotifications: string
    approvalNotificationsHelp: string
    autoResumeSession: string
    autoResumeSessionHelp: string
    fabSection: string
    fabToggle: string
    fabToggleHelp: string
    mediaHoverSection: string
    mediaHoverToggle: string
    mediaHoverToggleHelp: string
    velocitySection: string
    velocityToggle: string
    velocityToggleHelp: string
    posterSection: string
    posterToggle: string
    posterToggleHelp: string
    copilotKeywords: string
    copilotKeywordsPlaceholder: string
    copilotKeywordsHelp: string
    copilotKeywordRemove: (tag: string) => string
    trustedOrigins: string
    trustedOriginsHelp: string
    trustedOriginInput: string
    add: string
    invalidOrigin: string
    noTrustedOrigins: string
    remove: string
    removeOrigin: (origin: string) => string
    save: string
    cancel: string
    snapshotHint: (maxChars: number) => string
    relaySection: string
    relayHelp: string
    relayName: string
    relayNamePlaceholder: string
    relayProtocol: string
    relayProtocolClaude: string
    relayProtocolOpenai: string
    relayProtocolCodex: string
    relayBaseUrl: string
    relayToken: string
    relayTokenPlaceholder: (configured: boolean) => string
    relayModels: string
    relayModelsHelp: string
    relayModelsPlaceholder: string
    relayAdd: string
    relayRemove: string
    relaySetDefault: string
    relaySetDefaultHelp: string
    relayFetchModels: string
    relayFetching: string
    relayFetchOk: (count: number) => string
    relayNeedBaseUrl: string
    relayOpenaiListingNote: string
    relayTest: string
    relayTesting: string
    relayTestOk: (count: number, names: string) => string
    relayTestFailed: (reason: string) => string
    relayTestManualOnly: string
    relaySavedOk: string
    relaySaveFailed: (reason: string) => string
    relayEmpty: string
    relayInvalidName: string
    saving: string
    retrySave: string
    saveOk: string
    saveFailed: (reason: string) => string
  }
  update: {
    eyebrow: string
    title: string
    idleTitle: string
    idleBody: string
    checking: string
    checkingBody: string
    currentTitle: string
    currentBody: (latestVersion: string) => string
    availableTitle: (latestVersion: string) => string
    availableLoadingBody: string
    availableManagedBody: string
    availableCheckoutBody: string
    availableUnknownBody: string
    reloadReminder: string
    loadingInstall: string
    managedInstall: string
    checkoutInstall: string
    unknownInstall: string
    errorTitle: string
    errorBody: string
    check: string
    copyManagedCommand: string
    copyCheckoutCommand: string
    copied: string
    copyError: string
  }
  textSize: {
    open: string
    title: string
    smaller: string
    larger: string
    reset: string
    value: (percent: string) => string
  }
  app: {
    openSettings: string
    settings: string
    openSessions: string
    sessions: string
    newSession: string
    sessionPickerLoading: string
    sessionPickerEmpty: string
    emptyTitle: string
    emptyDescription: string
    overviewPage: string
    overviewPrompt: string
    assistant: string
    assistantWorking: string
    organizingResults: string
    thinking: string
    connectedPlaceholder: string
    disconnectedPlaceholder: string
    composerHelp: string
    sendMessage: string
    stopTurn: string
    continueGeneration: string
    stoppingTurn: string
    addImages: string
    imageUnavailable: string
    removeImage: (name: string) => string
    image: string
    imageLoading: string
    mediaLoadFailed: string
    imageRetry: string
    openImage: string
    openNamedImage: (name: string) => string
    viewLargeImage: string
    mediaPreview: string
    closeImage: string
    previousImage: string
    nextImage: string
    stageCount: (index: number, total: number) => string
    imageUnsupported: (name: string) => string
    imageTooMany: (max: number) => string
    imageTooLarge: (name: string, max: string) => string
    imageMessageTooLarge: (max: string) => string
    imageDimensionTooLarge: (name: string, max: number) => string
    imagePixelsTooLarge: (name: string, max: number) => string
    imageDecodeFailed: (name: string) => string
    imageModelUnsupported: string
    imageSubagentUnsupported: string
    imageSendFailed: (reason: string) => string
    attachMediaDownloadFailed: (name: string) => string
    attachMediaTimeout: (name: string, seconds: number) => string
    attachMediaSummary: (failed: number, total: number, first: string) => string
    /** 产物文件卡的类型名：document → 文档，pdf → PDF，其余 → 文件。 */
    fileKindDocument: string
    fileKindPdf: string
    fileKindFile: string
    selectionChip: string
    selectionAttached: string
    selectionTruncated: string
    removeSelection: string
    scrollToBottom: string
    /** 任务刻度轨与排队坞文案。 */
    queueDockBadge: (count: number) => string
    queueSteer: string
    queueSteerUnavailable: string
    queueSteerFailed: string
    queueEdit: string
    queueRemove: string
    queueSave: string
    queueCancelEdit: string
    queueSending: string
    queueEditFailed: string
    queueRemoveFailed: string
    railQueued: string
    railRunning: string
    railDone: string
    railFailed: string
    railTaskN: (index: number) => string
    railJumpTo: (index: number) => string
    taskDoneTitle: string
    taskFailedTitle: string
    taskDoneMessage: (preview: string) => string
    permissionControl: string
    permissionMenu: string
    permissionReadOnly: string
    permissionWorkspaceWrite: string
    permissionFullAccess: string
    permissionAuto: string
    permissionCustom: string
    permissionExperimental: string
    permissionPendingHint: string
    permissionDefaultHint: (name: string) => string
    permissionConfirmTitle: (label: string) => string
    permissionConfirmBody: (label: string, preset: string) => string
    permissionConfirmAccept: string
    permissionConfirmCancel: string
    permissionSwitchFailed: (reason: string) => string
    permissionUnavailable: string
    slashMenu: string
    slashCommands: string
    slashSkills: string
    slashLocal: string
    slashUserOnly: string
    slashLocalModel: string
    slashEmpty: string
    slashProvisional: string
    unknownCommand: (name: string) => string
    commandFailed: (reason: string) => string
    commandSucceeded: string
    commandProvisional: string
    commandAttachmentsUnsupported: string
    dismissNotice: string
  }
  /** Issue #2966 会话栏「自动/手动」模型选择器逐字稿（PM 字典 modelPicker.*） */
  modelPicker: {
    triggerAuto: string
    triggerAriaLabel: string
    panelTitle: string
    autoLabel: string
    autoHelp: string
    listEmpty: string
    listUnavailable: string
    rowSelectedAria: string
    fallbackSubtitle: string
    modelSubtitles: Record<string, string>
  }
}

const EN: PanelCopy = {
  documentTitle: 'OmniMux Elf Assistant',
  status: {
    connected: 'Connected',
    connecting: 'Connecting…',
    reconnecting: 'Reconnecting…',
    stopped: 'Disconnected',
  },
  approval: {
    eyebrow: 'Security check',
    readTitle: 'Allow page access?',
    actionTitle: 'Allow page action?',
    request: 'Request',
    origins: 'Origins involved',
    unknownOrigin: 'Unknown origin',
    deny: 'Deny',
    allowOnce: 'Allow once',
    alwaysAllowReads: 'Always allow reads',
    trustSession: 'Trust this domain for this session',
    trustDevToolsSession: 'Trust developer tools this session',
    readFootnote: 'Esc to deny; you can disable automatic reading in Settings at any time',
    actionFootnote: 'Esc to deny; temporary trust ends when the side panel closes; typed content is never shown',
  },
  tool: {
    running: 'Working on page',
    complete: 'Page action',
    inProgress: 'In progress',
    completed: 'Completed',
    done: 'Done',
    labels: {
      skill: 'Load skill',
      read: 'Read file',
      browser_snapshot: 'Read page',
      browser_click: 'Click element',
      browser_type: 'Enter text',
      browser_press: 'Press key',
      browser_scroll: 'Scroll page',
      browser_navigate: 'Open page',
      browser_open_tab: 'Open new tab',
      browser_list_tabs: 'List open tabs',
      browser_follow_tab: 'Follow tab',
      browser_close_tab: 'Close tab',
      browser_back: 'Go back',
      browser_forward: 'Go forward',
      browser_reload: 'Reload page',
      browser_get_text: 'Extract text',
      browser_wait: 'Wait for page',
      browser_screenshot: 'Capture screenshot',
      browser_clipboard: 'Use clipboard',
      browser_upload: 'Upload files',
      browser_devtools_elements: 'Inspect element',
      browser_devtools_set_element_style: 'Edit element style',
      browser_devtools_set_element_attribute: 'Edit attribute',
      browser_console_eval: 'Run page script',
      browser_console_logs: 'Read console logs',
      browser_devtools_network: 'Control network capture',
      browser_devtools_list_requests: 'List network requests',
      browser_devtools_get_request: 'Inspect request detail',
      browser_devtools_request_body: 'Read request body',
    },
    overflow: (shown, total) => `${shown.join(' → ')} → ${total - shown.length} more`,
  },
  tabHandoff: {
    eyebrow: 'Page handoff',
    assistant: 'Assistant',
    you: 'You',
    unknownTab: 'Untitled tab',
    closedTab: 'Closed tab',
    questionTitle: 'Follow your current page?',
    questionBody: (controlled, active) => `It is still bound to “${controlled}”, while you moved to “${active}”. Browser actions are paused until you choose.`,
    keep: 'Stay on original',
    keepAlways: 'Stay & stop asking',
    follow: 'Follow current page',
    backgroundTitle: () => 'Assistant stays on the original page',
    backgroundBody: (active) => `You are viewing “${active}”. Future browser actions still run on the original page.`,
    pinnedBody: (active) => `You are viewing “${active}”. Future browser actions still run on the original page, and switching tabs will not ask again.`,
    askAgain: 'Ask on tab switch',
    followCurrent: 'Follow current page',
    lostTitle: 'The controlled tab was closed',
    lostBody: 'Browser actions are paused to avoid operating the wrong page.',
    useCurrent: 'Use current page',
  },
  question: {
    eyebrow: 'Waiting for your answer',
    title: 'The assistant needs your input',
    customAlternative: 'Or type a different answer',
    customAnswer: 'Type your answer',
    dismiss: 'Dismiss',
    answer: 'Answer',
    answering: 'Answering…',
    alreadyAnswered: 'This question was already handled in another window.',
    answerRejected: 'The answer was not accepted. Review it and try again.',
  },
  settings: {
    back: 'Back to chat',
    eyebrow: 'Browser assistant',
    title: 'Settings',
    bridgeAddress: 'Bridge address',
    bridgeHelp: 'Leave blank to detect a local service automatically',
    bridgePlaceholder: 'Auto-detect 3080 / 3081 / 3090 / 14389 / 43189',
    tokenHelp: 'Pairing token required by every instance, local included',
    tokenPlaceholder: 'Paste the pairing token',
    pageSharing: 'Page content sharing',
    pageSharingHelp: 'Web page reading permission policy',
    sharingAuto: 'Share automatically (default)',
    sharingAsk: 'Ask every time',
    sharingOff: 'Off',
    unrestrictedBrowserAccess: 'Allow unrestricted browser control',
    unrestrictedBrowserAccessHelp: 'Perform actions without confirmation dialogs',
    devtoolsEnabled: 'Enable Chrome DevTools tools',
    devtoolsEnabledHelp: 'Off by default. Exposes 9 CDP tools when enabled.',
    devtoolsWarning: 'High privilege: lets the assistant inspect DOM/CSS, run page JavaScript, and capture network headers/bodies (Chrome shows a debugging bar). Always requires explicit confirmation and is never bypassed by unrestricted access or trusted domains.',
    devtoolsUnsupported: 'Chrome debugger API is unavailable in this browser build.',
    devtoolsAttached: (tabId) => tabId === undefined ? 'Debugger attached' : `Debugger attached (tab ${tabId})`,
    devtoolsDetached: 'Debugger detached',
    language: 'Language',
    languageHelp: 'Panel display language',
    languageFollowDsh: 'Follow DSH Configuration (Auto)',
    languageZh: '简体中文 (Simplified Chinese)',
    languageEn: 'English',
    approvalNotifications: 'Browser approval notifications',
    approvalNotificationsHelp: 'Send desktop notification when sidepanel is closed',
    autoResumeSession: "Resume this page's conversation",
    autoResumeSessionHelp: 'Auto-resume session for matching page URL',
    fabSection: 'Floating ball',
    fabToggle: 'Enable the floating ball',
    fabToggleHelp: 'Show the OmniMux companion ball in the bottom-right corner of every page',
    mediaHoverSection: 'Image toolbar',
    mediaHoverToggle: 'Show it while hovering over an image',
    mediaHoverToggleHelp: 'Enable the OmniMux capsule toolbar that appears when the pointer hovers over a page image or video',
    velocitySection: 'X velocity badge',
    velocityToggle: 'Show the X velocity badge',
    velocityToggleHelp: 'Show velocity metrics and comment-window hints on X tweets',
    posterSection: 'X poster',
    posterToggle: 'Show the poster trigger',
    posterToggleHelp: 'Adds "Create poster" under X posts. It generates a light or dark poster and a personal opinion; long posts are split into multiple pages, then opens the composer with the images attached and the text filled in.',
    copilotKeywords: 'Niche keywords',
    copilotKeywordsPlaceholder: 'Type a keyword and press Enter',
    copilotKeywordsHelp: 'Press Enter or type a comma to add. Used to pick feed tweets when the composer is empty.',
    copilotKeywordRemove: (tag) => `Remove ${tag}`,
    trustedOrigins: 'Always-allowed domains',
    trustedOriginsHelp: 'Trusted domains exempt from confirmation',
    trustedOriginInput: 'Domain to always trust (e.g. https://example.com or https://*.example.com)',
    add: 'Add',
    invalidOrigin: 'Enter an http:// or https:// origin, or a wildcard such as https://*.example.com.',
    noTrustedOrigins: 'No domains are currently trusted.',
    remove: 'Remove',
    removeOrigin: (origin) => `Remove ${origin}`,
    save: 'Save & Connect',
    cancel: 'Cancel',
    snapshotHint: (maxChars) => `Page snapshots are limited to ${maxChars} characters and longer content is truncated. Change snapshotMaxChars in the dsh plugin to adjust this limit.`,
    relaySection: 'Models & API relay',
    relayHelp: 'Custom model API relay routes',
    relayName: 'Profile name',
    relayNamePlaceholder: 'e.g. my-relay',
    relayProtocol: 'API format',
    relayProtocolClaude: 'Claude (Anthropic Messages)',
    relayProtocolOpenai: 'OpenAI (Chat Completions)',
    relayProtocolCodex: 'Codex (OpenAI Responses)',
    relayBaseUrl: 'Base URL',
    relayToken: 'Token',
    relayTokenPlaceholder: (configured) => configured ? 'Saved — type to replace' : 'API token for the relay',
    relayModels: 'Models',
    relayModelsHelp: 'One model per line as `id, context window` — e.g. `claude-sonnet-4-5, 200000`. The context window is optional.',
    relayModelsPlaceholder: 'model-id, 128000',
    relayFetchModels: 'Fetch models',
    relayFetching: 'Fetching models…',
    relayFetchOk: (count) => `Filled in ${count} models from the relay.`,
    relayNeedBaseUrl: 'Enter a base URL first.',
    relayOpenaiListingNote: ' (listed via the relay\'s OpenAI-compatible endpoint)',
    relayAdd: 'Add profile',
    relayRemove: 'Remove profile',
    relaySetDefault: 'Use as default model',
    relaySetDefaultHelp: 'New conversations start with the first model of this profile',
    relayTest: 'Test connection',
    relayTesting: 'Testing…',
    relayTestOk: (count, names) => `OK — ${count} model(s): ${names}`,
    relayTestFailed: (reason) => `Failed: ${reason}`,
    relayTestManualOnly: 'This protocol does not support listing models; fill them in manually.',
    relaySavedOk: 'Relay profiles saved.',
    relaySaveFailed: (reason) => `Saving failed: ${reason}`,
    relayEmpty: 'No relay profiles yet.',
    relayInvalidName: 'Enter a profile name.',
    saving: 'Saving…',
    retrySave: 'Retry save',
    saveOk: 'Settings saved; reconnected with the new configuration.',
    saveFailed: (reason) => `Save failed: ${reason}`,
  },
  update: {
    eyebrow: 'Release channel',
    title: 'Updates',
    idleTitle: 'Ready to check',
    idleBody: 'Compare this build with the version on GitHub main.',
    checking: 'Checking…',
    checkingBody: 'Reading the latest extension manifest from GitHub.',
    currentTitle: 'No update found',
    currentBody: (latestVersion) => `Repository version: v${latestVersion}.`,
    availableTitle: (latestVersion) => `Version ${latestVersion} is available`,
    availableLoadingBody: 'Confirming how this extension was installed before offering an update command.',
    availableManagedBody: 'Copy the managed update command and run it in Terminal.',
    availableCheckoutBody: 'Pull or switch to the revision you want in the original checkout, then rerun its installer.',
    availableUnknownBody: 'This copy predates install-source metadata. Use the same update flow you originally installed with; no command will be copied.',
    reloadReminder: 'After updating, open chrome://extensions, find “dsh Browser Assistant,” click the rotating-arrow Reload button on its card, then restart dsh.',
    loadingInstall: 'Identifying install…',
    managedInstall: 'Managed install',
    checkoutInstall: 'Local checkout',
    unknownInstall: 'Install source unknown',
    errorTitle: 'Could not check for updates',
    errorBody: 'Check your network connection and try again.',
    check: 'Check for updates',
    copyManagedCommand: 'Copy update command',
    copyCheckoutCommand: 'Copy checkout command',
    copied: 'Command copied',
    copyError: 'Could not copy the command. Run the installer from the original installation source instead.',
  },
  textSize: {
    open: 'Text size',
    title: 'Text size',
    smaller: 'Smaller text',
    larger: 'Larger text',
    reset: 'Reset',
    value: (percent) => `Text size ${percent}`,
  },
  app: {
    openSettings: 'Open settings',
    settings: 'Settings',
    openSessions: 'Session history',
    sessions: 'Sessions',
    newSession: 'New chat',
    sessionPickerLoading: 'Loading…',
    sessionPickerEmpty: 'No past sessions yet',
    emptyTitle: 'Hand me the current page',
    emptyDescription: 'I can read the page, find information, and click, fill, or navigate for you.',
    overviewPage: 'Give me an overview',
    overviewPrompt: 'First give me an overview of the current page, tell me the most important information, and wait for my next instruction.',
    assistant: 'Assistant',
    assistantWorking: 'Assistant is working',
    organizingResults: 'Organizing results',
    thinking: 'Thinking',
    connectedPlaceholder: 'Tell me what you want to do on this page…',
    disconnectedPlaceholder: 'Connect to dsh to get started',
    composerHelp: 'Enter to send, Shift + Enter for a new line',
    sendMessage: 'Send message',
    stopTurn: 'Stop generating',
    continueGeneration: 'Continue generating',
    stoppingTurn: 'Stopping…',
    addImages: 'Add images',
    imageUnavailable: 'This dsh host does not advertise image input',
    removeImage: (name) => `Remove ${name}`,
    image: 'Image',
    imageLoading: 'Loading…',
    mediaLoadFailed: 'Media failed to load',
    imageRetry: 'Retry',
    openImage: 'Open original image',
    openNamedImage: (name) => `Open ${name}`,
    viewLargeImage: 'View larger',
    mediaPreview: 'Media preview',
    closeImage: 'Close preview',
    previousImage: 'Previous media',
    nextImage: 'Next media',
    stageCount: (index, total) => `${index} / ${total}`,
    imageUnsupported: (name) => `${name} is not an image format supported by this dsh host.`,
    imageTooMany: (max) => `You can attach up to ${max} images to one message.`,
    imageTooLarge: (name, max) => `${name} is larger than the per-image limit of ${max}.`,
    imageMessageTooLarge: (max) => `The images in this message exceed the combined limit of ${max}.`,
    imageDimensionTooLarge: (name, max) => `${name} exceeds the maximum width or height of ${max}px.`,
    imagePixelsTooLarge: (name, max) => `${name} exceeds the ${max.toLocaleString()}-pixel limit.`,
    imageDecodeFailed: (name) => `${name} could not be decoded as an image.`,
    imageModelUnsupported: 'The current model does not support images; switch to a model that does.',
    imageSubagentUnsupported: 'Subagent sessions do not support images yet.',
    imageSendFailed: (reason) => `Sending images failed (${reason}). Your draft has been restored; try again.`,
    attachMediaDownloadFailed: (name) => `${name} could not be downloaded, so it is not in your message.`,
    attachMediaTimeout: (name, seconds) => `${name} did not download within ${seconds}s, so it is not in your message.`,
    attachMediaSummary: (failed, total, first) => `${failed} of ${total} page media are not in your message — ${first}`,
    fileKindDocument: 'Document',
    fileKindPdf: 'PDF',
    fileKindFile: 'File',
    selectionChip: '1 selection',
    selectionAttached: 'Selected text',
    selectionTruncated: '(truncated)',
    removeSelection: 'Remove the selected text',
    scrollToBottom: 'Scroll to latest',
    queueDockBadge: (count) => `${count} queued messages`,
    queueSteer: 'Steer queued message',
    queueSteerUnavailable: 'Steering is available only while the agent is running',
    queueSteerFailed: 'Steering failed. Try again.',
    queueEdit: 'Edit queued message',
    queueRemove: 'Remove queued message',
    queueSave: 'Save queued message',
    queueCancelEdit: 'Cancel editing',
    queueSending: 'Sending…',
    queueEditFailed: 'Edit failed: this message may have already started sending.',
    queueRemoveFailed: 'Removal failed: this message may have already started sending.',
    railQueued: 'Queued',
    railRunning: 'Running',
    railDone: 'Done',
    railFailed: 'Failed',
    railTaskN: (index) => `Task ${index}`,
    railJumpTo: (index) => `Jump to task ${index}`,
    taskDoneTitle: 'Task completed',
    taskFailedTitle: 'Task failed',
    taskDoneMessage: (preview) => preview,
    permissionControl: 'Permission',
    permissionMenu: 'Permission presets',
    permissionReadOnly: 'Read only',
    permissionWorkspaceWrite: 'Workspace edits',
    permissionFullAccess: 'Full access',
    permissionAuto: 'Auto review',
    permissionCustom: 'Custom',
    permissionExperimental: 'EXP',
    permissionPendingHint: 'Applies when the first message creates this chat',
    permissionDefaultHint: (name) => `New chats start from ${name}`,
    permissionConfirmTitle: (label) => `Switch to ${label}?`,
    permissionConfirmBody: (label, preset) => preset === 'danger-full-access'
      ? `Full access runs file and command operations without asking for approval. Only continue if you trust this conversation (${label}).`
      : `Auto review is experimental: a separate reviewer judges each risky call. Only continue if you accept that risk (${label}).`,
    permissionConfirmAccept: 'Switch',
    permissionConfirmCancel: 'Cancel',
    permissionSwitchFailed: (reason) => `Could not switch permission preset: ${reason}`,
    permissionUnavailable: 'This dsh host does not expose permission presets',
    slashMenu: 'Slash commands',
    slashCommands: 'Commands',
    slashSkills: 'Skills',
    slashLocal: 'This panel',
    slashUserOnly: 'User only',
    slashLocalModel: 'Choose the model for the next turn',
    slashEmpty: 'No matching command or skill',
    slashProvisional: 'Session commands unlock after the first message',
    unknownCommand: (name) => `/${name} is not a command or skill, so it was not sent. Start the line with a space to send it as text.`,
    commandFailed: (reason) => `Command failed: ${reason}`,
    commandSucceeded: 'Command finished',
    commandProvisional: 'This command needs a live chat: send a message first',
    commandAttachmentsUnsupported: 'Slash commands do not accept image or text attachments here.',
    dismissNotice: 'Dismiss notice',
  },
  modelPicker: {
    triggerAuto: 'Auto',
    triggerAriaLabel: 'Choose model',
    panelTitle: 'Model',
    autoLabel: 'Auto',
    autoHelp: 'Picks a model for each message',
    listEmpty: 'No models available',
    listUnavailable: 'Model list unavailable',
    rowSelectedAria: 'In use',
    fallbackSubtitle: 'General chat model',
    modelSubtitles: {
      'gpt-6-astra': 'Flagship general model',
      'gpt-5.6-sol': 'Fast general model',
      'gpt-5.6-terra': 'Balanced general model',
      'gpt-5.6-luna': 'Balanced general model',
      'gpt-5.5': 'General model',
      'gpt-5.3-codex-spark': 'Code generation model',
      'grok-4.20-0309-non-reasoning': 'Direct chat model',
      'grok-4.20-0309-reasoning': 'Reasoning chat model',
      'grok-4.20-multi-agent-0309': 'Multi-agent collaboration',
      'grok-4.3': 'General chat model',
      'grok-4.5': 'General chat model',
      'grok-4.6': 'General chat model',
      'grok-build-0.1': 'Build assistance model',
    },
  },
}

const ZH: PanelCopy = {
  documentTitle: 'OmniMux-精灵助手',
  status: {
    connected: '已连接',
    connecting: '连接中…',
    reconnecting: '重连中…',
    stopped: '未连接',
  },
  approval: {
    eyebrow: '安全检查',
    readTitle: '允许读取页面？',
    actionTitle: '允许执行页面操作？',
    request: '请求',
    origins: '涉及来源',
    unknownOrigin: '未知来源',
    deny: '拒绝',
    allowOnce: '仅允许这一次',
    alwaysAllowReads: '始终允许读取',
    trustSession: '本次会话信任此域',
    trustDevToolsSession: '本次会话允许开发者工具',
    readFootnote: 'Esc 拒绝，可随时在设置中关闭自动读取',
    actionFootnote: 'Esc 拒绝，关闭侧栏后临时信任失效，输入内容不会显示',
  },
  tool: {
    running: '正在操作页面',
    complete: '页面操作',
    inProgress: '进行中',
    completed: '已完成',
    done: '完成',
    labels: {
      skill: '加载技能',
      read: '读取文件',
      browser_snapshot: '读取页面',
      browser_click: '点击元素',
      browser_type: '填写内容',
      browser_press: '按下按键',
      browser_scroll: '滚动页面',
      browser_navigate: '打开页面',
      browser_open_tab: '打开新标签页',
      browser_list_tabs: '列出标签页',
      browser_follow_tab: '跟随标签页',
      browser_close_tab: '关闭标签页',
      browser_back: '返回上一页',
      browser_forward: '前进下一页',
      browser_reload: '刷新页面',
      browser_get_text: '提取文字',
      browser_wait: '等待页面',
      browser_screenshot: '截取屏幕',
      browser_clipboard: '读写剪贴板',
      browser_upload: '上传本地文件',
      browser_devtools_elements: '检查页面元素',
      browser_devtools_set_element_style: '修改元素样式',
      browser_devtools_set_element_attribute: '读写元素属性',
      browser_console_eval: '执行页面脚本',
      browser_console_logs: '读取控制台日志',
      browser_devtools_network: '控制网络抓包',
      browser_devtools_list_requests: '查看网络请求',
      browser_devtools_get_request: '检查请求详情',
      browser_devtools_request_body: '读取请求正文',
    },
    overflow: (shown, total) => `${shown.join(' → ')} 等${total}个工具`,
  },
  tabHandoff: {
    eyebrow: '页面交接',
    assistant: '助手',
    you: '你',
    unknownTab: '未命名标签页',
    closedTab: '已关闭的标签页',
    questionTitle: '助手要跟随当前页面吗？',
    questionBody: (controlled, active) => `助手仍绑定“${controlled}”，你刚切到“${active}”。选择前，浏览器操作会暂停。`,
    keep: '留在原页面',
    keepAlways: '留在原页面并不再询问',
    follow: '跟随当前页面',
    backgroundTitle: () => '助手仍在原页面',
    backgroundBody: (active) => `你正在查看“${active}”，后续浏览器操作仍会在原页面执行。`,
    pinnedBody: (active) => `你正在查看“${active}”，后续浏览器操作仍会在原页面执行；切换标签页时不会再询问。`,
    askAgain: '切换标签页时重新询问',
    followCurrent: '改为跟随当前页',
    lostTitle: '受控标签页已关闭',
    lostBody: '为避免操作错页，浏览器操作已暂停。',
    useCurrent: '使用当前页面',
  },
  question: {
    eyebrow: '等待你的回答',
    title: '助手需要你确认',
    customAlternative: '或输入其他答案',
    customAnswer: '输入你的答案',
    dismiss: '放弃',
    answer: '回答',
    answering: '回答中…',
    alreadyAnswered: '这个问题已在另一个窗口中处理。',
    answerRejected: '回答未被接受，请检查后重试。',
  },
  settings: {
    back: '返回对话',
    eyebrow: '浏览器助手',
    title: '设置',
    bridgeAddress: '桥地址',
    bridgeHelp: '留空时自动检测本机服务',
    bridgePlaceholder: '自动检测 3080 / 3081 / 3090 / 14389 / 43189',
    tokenHelp: '任何实例都需要配对令牌，本机同样需要',
    tokenPlaceholder: '粘贴配对令牌',
    pageSharing: '页面内容共享',
    pageSharingHelp: '助手读取网页正文策略',
    sharingAuto: '自动共享（默认）',
    sharingAsk: '每次询问',
    sharingOff: '关闭',
    unrestrictedBrowserAccess: '允许模型完全控制浏览器',
    unrestrictedBrowserAccessHelp: '无需弹窗二次确认即可操作网页与标签页',
    devtoolsEnabled: '启用浏览器开发者工具',
    devtoolsEnabledHelp: '默认关闭；手动开启后才会向助手注册 9 项 CDP 调试工具',
    devtoolsWarning: '高权限提示：开启后模型可检查 DOM 与样式、在页面执行 JS 表达式并捕获网络请求头与响应体（浏览器会显示调试提示栏）；完整控制开关与免确认域名白名单均不放行本组操作。',
    devtoolsUnsupported: '当前浏览器构建不支持 Chrome debugger 接口。',
    devtoolsAttached: (tabId) => tabId === undefined ? '调试器已附加' : `调试器已附加（标签页 ${tabId}）`,
    devtoolsDetached: '调试器未附加',
    language: '界面语言',
    languageHelp: '侧边栏界面显示语言',
    languageFollowDsh: '跟随 DSH 运行时配置（自动）',
    languageZh: '简体中文',
    languageEn: 'English',
    approvalNotifications: '浏览器审批通知',
    approvalNotificationsHelp: '侧栏关闭时通过系统通知提醒审批',
    autoResumeSession: '续接当前页面会话',
    autoResumeSessionHelp: '重开同网址标签页时自动恢复对应会话',
    fabSection: '悬浮球',
    fabToggle: '启用悬浮球',
    fabToggleHelp: '控制网页右下角全局悬浮球是否显示',
    mediaHoverSection: '图片工具栏',
    mediaHoverToggle: '悬停在图片上时显示',
    mediaHoverToggleHelp: '控制页面图片、视频悬停感知的 OmniMux 胶囊工具栏是否启用',
    velocitySection: 'X 爆速角标',
    velocityToggle: '显示 X 爆速角标',
    velocityToggleHelp: '在 X 推文上展示爆速指标与评论机会提示。',
    posterSection: 'X 海报',
    posterToggle: '显示「生成海报」入口',
    posterToggleHelp: '在 X 推文下增加「生成海报」：选择黑白主题后生成海报与个人观点；长文自动拆成多页，跳到发帖页自动附图并预填正文，发布仍由你确认。',
    copilotKeywords: '推特赛道关键词',
    copilotKeywordsPlaceholder: '输入关键词后按回车，例如：AI',
    copilotKeywordsHelp: '按回车或输入逗号添加。发帖框为空时，优先挑选与这些词相关的热帖作为灵感。',
    copilotKeywordRemove: (tag) => `移除 ${tag}`,
    trustedOrigins: '永久免确认域名',
    trustedOriginsHelp: '免除操作审批的受信域名（支持通配符）',
    trustedOriginInput: '要永久信任的域名（如 https://example.com 或 https://*.example.com）',
    add: '添加',
    invalidOrigin: '请输入 http://、https:// 来源或 https://*.example.com 形式的通配符。',
    noTrustedOrigins: '尚未信任任何域名。',
    remove: '移除',
    removeOrigin: (origin) => `移除 ${origin}`,
    save: '保存并连接',
    cancel: '取消',
    snapshotHint: (maxChars) => `页面快照上限为 ${maxChars} 字符，超出内容会被截断。可在 dsh 插件中调整 snapshotMaxChars。`,
    relaySection: '模型与中转服务',
    relayHelp: '配置自定义模型中转路由，保存即生效',
    relayName: '档案名称',
    relayNamePlaceholder: '例如 my-relay',
    relayProtocol: '接口格式',
    relayProtocolClaude: 'Claude（Anthropic Messages）',
    relayProtocolOpenai: 'OpenAI（Chat Completions）',
    relayProtocolCodex: 'Codex（OpenAI Responses）',
    relayBaseUrl: '中转地址 Base URL',
    relayToken: '令牌 Token',
    relayTokenPlaceholder: (configured) => configured ? '已保存 — 输入可替换' : '中转站的 API 令牌',
    relayModels: '模型列表',
    relayModelsHelp: '每行一个模型，格式 `模型ID, 上下文窗口` — 如 `claude-sonnet-4-5, 200000`。上下文窗口可省略。',
    relayModelsPlaceholder: 'model-id, 128000',
    relayFetchModels: '获取模型列表',
    relayFetching: '正在获取模型列表…',
    relayFetchOk: (count) => `已从中转站填入 ${count} 个模型。`,
    relayNeedBaseUrl: '请先填写中转地址 Base URL。',
    relayOpenaiListingNote: '（经中转站的 OpenAI 兼容接口列出）',
    relayAdd: '添加档案',
    relayRemove: '删除档案',
    relaySetDefault: '设为默认模型',
    relaySetDefaultHelp: '新会话将默认使用该档案的第一个模型',
    relayTest: '测试连接',
    relayTesting: '测试中…',
    relayTestOk: (count, names) => `连接成功 — ${count} 个模型：${names}`,
    relayTestFailed: (reason) => `连接失败：${reason}`,
    relayTestManualOnly: '该协议不支持在线列出模型，请手动填写模型列表。',
    relaySavedOk: '中转配置已保存。',
    relaySaveFailed: (reason) => `保存失败：${reason}`,
    relayEmpty: '还没有中转档案。',
    relayInvalidName: '请填写档案名称。',
    saving: '保存中…',
    retrySave: '重试保存',
    saveOk: '设置已保存，已按新的连接配置重新连接。',
    saveFailed: (reason) => `保存失败：${reason}`,
  },
  update: {
    eyebrow: '发布通道',
    title: '软件更新',
    idleTitle: '可以检查新版本',
    idleBody: '与 GitHub main 上的扩展版本进行比较。',
    checking: '正在检查…',
    checkingBody: '正在读取 GitHub 上的最新扩展清单。',
    currentTitle: '未发现更新',
    currentBody: (latestVersion) => `仓库版本：v${latestVersion}。`,
    availableTitle: (latestVersion) => `发现新版本 ${latestVersion}`,
    availableLoadingBody: '正在确认此扩展的安装来源，然后再提供更新命令。',
    availableManagedBody: '复制托管更新命令并在终端运行。',
    availableCheckoutBody: '请先在原 checkout 中 pull 或切换到目标 revision，再重新运行其中的安装脚本。',
    availableUnknownBody: '这个副本没有安装来源记录。请沿用最初的更新方式；这里不会复制可能覆盖来源的命令。',
    reloadReminder: '更新完成后，打开 chrome://extensions，找到“dsh 浏览器助手”，点击卡片上的“重新加载”旋转箭头，然后重启 dsh。',
    loadingInstall: '正在识别安装来源…',
    managedInstall: '托管安装',
    checkoutInstall: '本地 checkout',
    unknownInstall: '安装来源未知',
    errorTitle: '暂时无法检查更新',
    errorBody: '请检查网络连接，然后重试。',
    check: '检查更新',
    copyManagedCommand: '复制更新命令',
    copyCheckoutCommand: '复制 checkout 命令',
    copied: '命令已复制',
    copyError: '无法复制命令，请回到原安装来源重新运行安装脚本。',
  },
  textSize: {
    open: '字号',
    title: '字号',
    smaller: '缩小字号',
    larger: '放大字号',
    reset: '恢复默认',
    value: (percent) => `字号 ${percent}`,
  },
  app: {
    openSettings: '打开设置',
    settings: '设置',
    openSessions: '历史会话',
    sessions: '会话',
    newSession: '新对话',
    sessionPickerLoading: '加载中…',
    sessionPickerEmpty: '暂无历史会话',
    emptyTitle: '把当前页面交给我',
    emptyDescription: '我可以阅读页面、查找信息，也可以替你点击、填写和导航。',
    overviewPage: '先概览这个页面',
    overviewPrompt: '请先概览当前页面，告诉我最重要的信息，并等待我的下一步指令。',
    assistant: '助手',
    assistantWorking: '助手正在处理',
    organizingResults: '正在整理结果',
    thinking: '正在思考',
    connectedPlaceholder: '告诉我想在这个页面做什么…',
    disconnectedPlaceholder: '连接 dsh 后即可开始',
    composerHelp: 'Enter 发送，Shift + Enter 换行',
    sendMessage: '发送消息',
    stopTurn: '停止生成',
    continueGeneration: '继续生成',
    stoppingTurn: '正在停止…',
    addImages: '添加图片',
    imageUnavailable: '当前 dsh 宿主未声明图片输入能力',
    removeImage: (name) => `移除 ${name}`,
    image: '图片',
    imageLoading: '加载中…',
    mediaLoadFailed: '媒体加载失败',
    imageRetry: '重试',
    openImage: '查看原图',
    openNamedImage: (name) => `查看 ${name}`,
    viewLargeImage: '查看大图',
    mediaPreview: '媒体预览',
    closeImage: '关闭预览',
    previousImage: '上一张',
    nextImage: '下一张',
    stageCount: (index, total) => `${index} / ${total}`,
    imageUnsupported: (name) => `${name} 不是当前 dsh 宿主支持的图片格式。`,
    imageTooMany: (max) => `每条消息最多可添加 ${max} 张图片。`,
    imageTooLarge: (name, max) => `${name} 超过单张图片 ${max} 的限制。`,
    imageMessageTooLarge: (max) => `本条消息的图片总大小超过 ${max}。`,
    imageDimensionTooLarge: (name, max) => `${name} 的宽或高超过 ${max}px。`,
    imagePixelsTooLarge: (name, max) => `${name} 超过 ${max.toLocaleString()} 像素的限制。`,
    imageDecodeFailed: (name) => `无法将 ${name} 解码为图片。`,
    imageModelUnsupported: '当前模型不支持图片，请切换到支持图片的模型。',
    imageSubagentUnsupported: '子智能体会话暂不支持图片。',
    imageSendFailed: (reason) => `图片发送失败（${reason}）。草稿已恢复，请重试。`,
    attachMediaDownloadFailed: (name) => `${name} 下载失败，未加入待发区。`,
    attachMediaTimeout: (name, seconds) => `${name} 下载超过 ${seconds} 秒，未加入待发区。`,
    attachMediaSummary: (failed, total, first) => `${total} 个素材中有 ${failed} 个未加入待发区 —— ${first}`,
    fileKindDocument: '文档',
    fileKindPdf: 'PDF',
    fileKindFile: '文件',
    selectionChip: '1 处选中内容',
    selectionAttached: '选中的网页内容',
    selectionTruncated: '（已截断）',
    removeSelection: '移除选中内容',
    scrollToBottom: '回到最新消息',
    queueDockBadge: (count) => `${count} 条排队消息`,
    queueSteer: '插话发送',
    queueSteerUnavailable: '仅运行中可插话发送',
    queueSteerFailed: '插话发送失败，请重试。',
    queueEdit: '编辑排队消息',
    queueRemove: '删除排队消息',
    queueSave: '保存排队消息',
    queueCancelEdit: '取消编辑',
    queueSending: '发送中…',
    queueEditFailed: '编辑失败：这条消息可能已经开始发送。',
    queueRemoveFailed: '删除失败：这条消息可能已经开始发送。',
    railQueued: '排队中',
    railRunning: '进行中',
    railDone: '已完成',
    railFailed: '未完成',
    railTaskN: (index) => `第 ${index} 个任务`,
    railJumpTo: (index) => `跳转到第 ${index} 个任务`,
    taskDoneTitle: '任务完成',
    taskFailedTitle: '任务未完成',
    taskDoneMessage: (preview) => preview,
    permissionControl: '权限模式',
    permissionMenu: '权限预设',
    permissionReadOnly: '仅可查看',
    permissionWorkspaceWrite: '工作区可改',
    permissionFullAccess: '完全权限',
    permissionAuto: '自动审查',
    permissionCustom: '自定义',
    permissionExperimental: 'EXP',
    permissionPendingHint: '发送首条消息创建会话时生效',
    permissionDefaultHint: (name) => `新建会话默认：${name}`,
    permissionConfirmTitle: (label) => `切换到「${label}」？`,
    permissionConfirmBody: (label, preset) => preset === 'danger-full-access'
      ? `完全权限（${label}）下文件与命令操作不再逐次请求批准，请仅在你信任当前对话时继续。`
      : `自动审查（${label}）为实验能力，将由独立审查判断风险调用，请确认接受该风险。`,
    permissionConfirmAccept: '确认切换',
    permissionConfirmCancel: '取消',
    permissionSwitchFailed: (reason) => `切换权限预设失败：${reason}`,
    permissionUnavailable: '当前 dsh 宿主未启用权限预设',
    slashMenu: '斜杠菜单',
    slashCommands: '命令',
    slashSkills: '技能',
    slashLocal: '面板内置',
    slashUserOnly: '仅用户',
    slashLocalModel: '选择下一轮模型',
    slashEmpty: '未找到匹配命令',
    slashProvisional: '会话命令将在首条消息创建会话后可用',
    unknownCommand: (name) => `/${name} 不是可用命令或技能，已阻止发送。如需按普通文本发送，请在行首加一个空格。`,
    commandFailed: (reason) => `命令执行失败：${reason}`,
    commandSucceeded: '命令已执行',
    commandProvisional: '该命令需要先创建会话，请先发送一条消息',
    commandAttachmentsUnsupported: '斜杠命令不支持附带图片或选中内容，请先移除附件或改为普通消息。',
    dismissNotice: '关闭提示',
  },
  modelPicker: {
    triggerAuto: '自动',
    triggerAriaLabel: '选择模型',
    panelTitle: '模型',
    autoLabel: '自动',
    autoHelp: '每条消息自动选择模型',
    listEmpty: '暂无可用模型',
    listUnavailable: '模型列表暂不可用',
    rowSelectedAria: '当前使用',
    fallbackSubtitle: '通用对话模型',
    modelSubtitles: {
      'gpt-6-astra': '旗舰通用模型',
      'gpt-5.6-sol': '快速通用模型',
      'gpt-5.6-terra': '均衡通用模型',
      'gpt-5.6-luna': '均衡通用模型',
      'gpt-5.5': '通用模型',
      'gpt-5.3-codex-spark': '代码生成模型',
      'grok-4.20-0309-non-reasoning': '直接对话模型',
      'grok-4.20-0309-reasoning': '推理对话模型',
      'grok-4.20-multi-agent-0309': '多智能体协作',
      'grok-4.3': '通用对话模型',
      'grok-4.5': '通用对话模型',
      'grok-4.6': '通用对话模型',
      'grok-build-0.1': '构建辅助模型',
    },
  },
}

export const PANEL_COPY: Record<UiLocale, PanelCopy> = { en: EN, zh: ZH }
