export const KIMI_CREDENTIAL_FILE = 'credentials/kimi-code.json'

/**
 * Local CLI capabilities shared by the Host and client. Brand-specific launch
 * arguments, login ownership and profile locations live here.
 *
 * `auth`, `login` and `update` are per-CLI capability descriptors, not guesses.
 * `auth` names the CLI capability that establishes sign-in state. `login`
 * starts the vendor's interactive login, and `acp` describes authenticated
 * model discovery and text execution over stdio.
 */
export const KNOWN_AGENTS = Object.freeze([
  {
    id: 'claude',
    name: 'Claude Code',
    bin: 'claude',
    profileEnv: Object.freeze(['CLAUDE_CONFIG_DIR']),
    text: Object.freeze({ args: Object.freeze(['-p', '--output-format', 'text']), modelFlag: '--model' }),
    auth: Object.freeze({
      kind: 'command',
      command: Object.freeze({ bin: 'claude', args: Object.freeze(['auth', 'status']) }),
      jsonFlag: 'loggedIn',
    }),
    login: Object.freeze({ bin: 'claude', args: Object.freeze(['auth', 'login']) }),
    update: Object.freeze({ channel: 'npm', npmPackage: '@anthropic-ai/claude-code' }),
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    bin: 'codex',
    profileEnv: Object.freeze(['CODEX_HOME']),
    text: Object.freeze({ args: Object.freeze(['exec', '--skip-git-repo-check']), modelFlag: '-m', isolatedWorkdir: true }),
    // `codex login status` prints nothing to stdout: the exit code is the answer.
    auth: Object.freeze({
      kind: 'command',
      command: Object.freeze({ bin: 'codex', args: Object.freeze(['login', 'status']) }),
    }),
    login: Object.freeze({ bin: 'codex', args: Object.freeze(['login']) }),
    update: Object.freeze({ channel: 'npm', npmPackage: '@openai/codex' }),
  },
  {
    id: 'kimi',
    name: 'Kimi CLI',
    bin: 'kimi',
    profileEnv: Object.freeze(['KIMI_CODE_HOME']),
    text: Object.freeze({ args: Object.freeze(['-p']), modelFlag: '-m' }),
    auth: Object.freeze({
      kind: 'file',
      paths: Object.freeze([KIMI_CREDENTIAL_FILE]),
      tokenKeys: Object.freeze(['access_token', 'refresh_token']),
    }),
    login: Object.freeze({ bin: 'kimi', args: Object.freeze(['login']) }),
    // Native install: npm ships a different artifact on a diverged version
    // train, so this CLI's own release ledger is the only truthful source.
    update: Object.freeze({
      channel: 'self',
      // `--yes` exists on newer builds; 0.34 ignores it. Without a TTY even
      // 0.34 only prints the manual command and exits 0.
      selfCommand: Object.freeze({ bin: 'kimi', args: Object.freeze(['upgrade', '--yes']) }),
      ledgerPath: '.kimi-code/updates/latest.json',
      ledgerVersionKey: 'latest',
      // 0.34.0's upgrade cannot install non-interactively: it prints the text
      // below and exits 0 without touching the binary. Re-run the official
      // installer (the same command Kimi's own native upgrade spawns).
      manualOnlyPattern: 'To update manually|Auto-update is not supported',
      fallbackCommand: Object.freeze({
        darwin: Object.freeze({ bin: 'bash', args: Object.freeze(['-c', 'set -o pipefail; curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash']) }),
        linux: Object.freeze({ bin: 'bash', args: Object.freeze(['-c', 'set -o pipefail; curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash']) }),
        win32: Object.freeze({ bin: 'powershell', args: Object.freeze(['-NoProfile', '-Command', 'irm https://code.kimi.com/kimi-code/install.ps1 | iex']) }),
      }),
    }),
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    bin: 'qwen',
    text: Object.freeze({ args: Object.freeze(['-p']), modelFlag: '-m' }),
    acp: Object.freeze({
      providerId: 'qwen-cli',
      args: Object.freeze(['--acp', '--chat-recording=false', '--safe-mode', '--approval-mode=plan', '--max-tool-calls=0']),
      legacyModelConfigId: 'model',
      allowUnverifiedAuth: true,
      sessionMode: 'stateful-delta',
      defaultContextWindow: 128_000,
      maxPromptBytes: 256 * 1024,
      cleanupPolicy: Object.freeze({ idleTimeoutMs: 10 * 60_000, killProcessGroup: true }),
      security: Object.freeze({ allowNativeFs: false, allowNativeTerminal: false, safeModeEnforced: true }),
    }),
    auth: Object.freeze({
      kind: 'config',
      path: '.qwen/settings.json',
      selectedTypePath: 'security.auth.selectedType',
      providersPath: 'modelProviders',
      envPath: 'env',
      // Default key variable per protocol; a model entry may override it with envKey.
      defaultEnvKeys: Object.freeze({
        openai: 'OPENAI_API_KEY',
        anthropic: 'ANTHROPIC_API_KEY',
        gemini: 'GEMINI_API_KEY',
        'vertex-ai': 'GOOGLE_API_KEY',
      }),
      // Qwen retired the account OAuth flow; keep reading its old store as a fallback.
      legacyPaths: Object.freeze(['.qwen/oauth_creds.json']),
      legacyTokenKeys: Object.freeze(['access_token']),
    }),
    // Qwen retired its account OAuth flow; there is no sign-in command to run.
    login: null,
    update: Object.freeze({ channel: 'npm', npmPackage: '@qwen-code/qwen-code' }),
  },
  {
    id: 'cursor',
    name: 'Cursor Agent',
    bin: 'cursor-agent',
    alias: 'agent',
    aliasTarget: /^cursor-agent(?:[.-]|$)/i,
    versionPattern: /^(?:Cursor(?:[ -](?:Agent|CLI))?\s+(?:version\s+)?v?\d|20\d{2}\.\d{1,2}\.\d{1,2}-[a-f\d]{6,}\b)/i,
    profileEnv: Object.freeze(['CURSOR_DATA_DIR', 'XDG_CONFIG_HOME']),
    auth: Object.freeze({
      kind: 'command',
      command: Object.freeze({ bin: 'cursor-agent', args: Object.freeze(['status']) }),
      statusOutput: 'cursor',
    }),
    login: Object.freeze({ bin: 'cursor-agent', args: Object.freeze(['login']), mode: 'terminal' }),
    acp: Object.freeze({
      providerId: 'cursor-cli',
      args: Object.freeze(['acp']),
      safeModes: Object.freeze(['ask', 'plan']),
      requireSafeMode: true,
      sessionMode: 'stateful-delta',
      defaultContextWindow: 128_000,
      maxPromptBytes: 256 * 1024,
      cleanupPolicy: Object.freeze({ idleTimeoutMs: 10 * 60_000, killProcessGroup: true }),
      security: Object.freeze({ allowNativeFs: false, allowNativeTerminal: false, safeModeEnforced: true }),
    }),
  },
  {
    id: 'antigravity',
    name: 'Antigravity CLI',
    bin: 'agy',
    versionPattern: /^(?:(?:agy|Antigravity(?: CLI)?)\s+(?:version\s+)?)?v?\d+\.\d+\.\d+(?:[-+][a-z\d.-]+)?$/i,
    auth: Object.freeze({ kind: 'acp' }),
    login: Object.freeze({ bin: 'agy', args: Object.freeze(['acp', '--login']), mode: 'terminal' }),
    acp: Object.freeze({
      providerId: 'antigravity-cli',
      args: Object.freeze(['acp', '--sandbox']),
      safeModes: Object.freeze(['ask', 'plan', 'planning']),
      sessionMode: 'stateful-delta',
      resumePreference: 'resume',
      systemPromptMeta: 'antigravity',
      // Conservative working budget so DSH compaction triggers before vendor limits.
      defaultContextWindow: 110_000,
      // Keep strictly below Antigravity CLI's ~192 KiB silent tail-truncation limit.
      maxPromptBytes: 180 * 1024,
      cleanupPolicy: Object.freeze({ idleTimeoutMs: 10 * 60_000, killProcessGroup: true }),
      security: Object.freeze({ allowNativeFs: false, allowNativeTerminal: false, safeModeEnforced: true }),
    }),
  },
  {
    id: 'grok',
    name: 'Grok Build',
    bin: 'grok',
    alias: 'agent',
    aliasTarget: /^grok(?:[.-]|$)/i,
    versionPattern: /^grok(?: build)?\s+(?:version\s+)?v?\d+\.\d+\.\d+\b/i,
    profileEnv: Object.freeze(['GROK_HOME']),
    auth: Object.freeze({ kind: 'acp' }),
    login: Object.freeze({ bin: 'grok', args: Object.freeze(['login']), mode: 'terminal' }),
    acp: Object.freeze({
      providerId: 'grok-cli',
      args: Object.freeze(['--no-auto-update', '--permission-mode', 'plan', '--sandbox', 'enabled', '--no-subagents', 'agent', '--no-leader', 'stdio']),
      safeModes: Object.freeze(['plan']),
      sessionMode: 'stateful-delta',
      defaultContextWindow: 128_000,
      maxPromptBytes: 256 * 1024,
      cleanupPolicy: Object.freeze({ idleTimeoutMs: 10 * 60_000, killProcessGroup: true }),
      security: Object.freeze({ allowNativeFs: false, allowNativeTerminal: false, safeModeEnforced: true }),
    }),
  },
])

export const CLI_PROFILE_ENV = Object.freeze([...new Set(KNOWN_AGENTS.flatMap((agent) => agent.profileEnv ?? []))])

export function getKnownAgent(id) {
  const key = typeof id === 'string' ? id.trim() : ''
  return KNOWN_AGENTS.find((agent) => agent.id === key)
}

export function getAcpAgent(id) {
  const agent = getKnownAgent(id)
  return agent?.acp ? { id: agent.id, name: agent.name, ...agent.acp } : undefined
}
