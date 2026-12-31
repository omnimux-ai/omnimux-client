/**
 * Catalog, route parsing, isolated profile validation, custom ACP schema,
 * mode/effort normalization, and security denylists for local CLI agents.
 */
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, posix, resolve, sep, win32 } from 'node:path'

export const ROUTE_PREFIX = 'local-'
export const CUSTOM_PREFIX = 'local-acp-'
export const PROFILE_SEPARATOR = '@'
export const PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/u
export const KINDS = Object.freeze(['acp', 'codex', 'claude', 'pi', 'muse', 'zcode'])
export const MODES = Object.freeze(['read-only', 'workspace-write', 'danger-full-access'])
export const EFFORT_ORDER = Object.freeze(['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

export const MCP_SERVER_NAME = 'omnimux_bots'
export const LOCAL_TEAM_TOOL_RE = /^(?:mcp(?:__|_)omnimux_bots(?=[_:]|$)|omnimux_bots(?=[_:]|$))/i
export const INJECTED_GIT_CONFIG_ENV_RE = /^GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+)$/i

export const META_TOOL_NAMES = new Set([
  'search_tool',
  'search_tools',
  'use_tool',
  'list_tools',
  'tool_search',
  'toolsearch',
  'load_tool',
  'discover_tool',
  'discover_tools',
])

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u
const BLOCKED_ENV_EXACT = new Set([
  'PATH',
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'ACP_BACKEND',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'XAI_API_KEY',
  'ELECTRON_RUN_AS_NODE',
])
const BLOCKED_ENV_PREFIXES = Object.freeze([
  'OMNIMUX_',
  'DS_BOT_',
  'DSH_',
  'ANTIGRAVITY_',
  'AGY_',
  'DEEPSEEK_',
  'DYLD_',
])

export function isInjectedGitConfigEnvKey(key) {
  return typeof key === 'string' && INJECTED_GIT_CONFIG_ENV_RE.test(key)
}

export function isBlockedProfileEnvKey(key) {
  if (typeof key !== 'string') return true
  const upper = key.toUpperCase()
  if (BLOCKED_ENV_EXACT.has(upper) || isInjectedGitConfigEnvKey(upper)) return true
  return BLOCKED_ENV_PREFIXES.some(prefix => upper.startsWith(prefix))
}

export function bareToolName(name) {
  const clean = String(name ?? '').trim()
  if (!clean) return ''
  return clean
    .replace(/^mcp(?:__|_)[^_:]+(?:__|_|:)/i, '')
    .replace(/^omnimux_bots(?:__|:|_)/i, '')
    .toLowerCase()
}

export function isMetaToolCall(name) {
  return META_TOOL_NAMES.has(bareToolName(name))
}

export function sortEfforts(efforts = []) {
  return [...efforts].sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(String(a?.id ?? a ?? '').toLowerCase())
    const ib = EFFORT_ORDER.indexOf(String(b?.id ?? b ?? '').toLowerCase())
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return 0
  })
}

const QODER_CN_COMMANDS = ['qoderclicn', 'qodercn', 'qoder-cn']
const QODER_CN_SIGN_IN = { type: 'file', parts: ['.qoder-cn', '.auth', 'user'] }

export const ENGINES = Object.freeze({
  'local-claude-code': {
    id: 'local-claude-code',
    name: 'Claude Code',
    kind: 'claude',
    cmd: 'claude',
    args: [],
    railOrder: 1,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    profileEnv: 'CLAUDE_CONFIG_DIR',
    defaultConfigDir: ['.claude'],
    supportsProfiles: true,
    signIn: 'claude auth login',
    signedIn: {
      args: ['auth', 'status'],
      jsonFlag: 'loggedIn',
      fallback: { type: 'file', parts: ['.claude', '.credentials.json'], envDir: 'CLAUDE_CONFIG_DIR', jsonKeys: ['claudeAiOauth', 'oauthAccount'] },
    },
    modes: { 'read-only': 'plan', 'workspace-write': 'acceptEdits', 'danger-full-access': 'bypassPermissions' },
  },
  'local-codex-cli': {
    id: 'local-codex-cli',
    name: 'Codex CLI',
    kind: 'codex',
    cmd: 'codex',
    args: ['app-server', '--listen', 'stdio://'],
    railOrder: 2,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    profileEnv: 'CODEX_HOME',
    defaultConfigDir: ['.codex'],
    supportsProfiles: true,
    signIn: 'codex login',
    signedIn: {
      args: ['login', 'status'],
      okPattern: /logged in|authenticated|signed in/i,
      codexCustomProvider: true,
      fallback: { type: 'file', parts: ['.codex', 'auth.json'], envDir: 'CODEX_HOME', jsonKeys: ['tokens', 'OPENAI_API_KEY'] },
    },
    modes: { 'read-only': 'read-only', 'workspace-write': 'workspace-write', 'danger-full-access': 'danger-full-access' },
  },
  'local-devin-cli': {
    id: 'local-devin-cli',
    name: 'Devin CLI',
    kind: 'acp',
    cmd: 'devin',
    args: ['acp'],
    railOrder: 23,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    signIn: 'devin auth login',
    signedIn: {
      args: ['auth', 'status'],
      fallback: { type: 'platformFile', parts: ['devin', 'credentials.toml'], tomlKeys: ['windsurf_api_key', 'api_key'] },
    },
  },
  'local-cursor-cli': {
    id: 'local-cursor-cli',
    name: 'Cursor Agent',
    kind: 'acp',
    cmd: 'cursor-agent',
    args: ['acp'],
    railOrder: 8,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'cursor-agent login',
    signedIn: {
      args: ['status'],
      okPattern: /logged in|authenticated|cursor/i,
      fallback: { type: 'macKeychain', services: ['cursor-access-token', 'cursor-api-key'] },
    },
  },
  'local-copilot-cli': {
    id: 'local-copilot-cli',
    name: 'GitHub Copilot CLI',
    kind: 'acp',
    cmd: 'copilot',
    args: ['--acp'],
    railOrder: 10,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    signIn: 'copilot login',
    signedIn: { args: ['auth', 'status'] },
  },
  'local-gemini-cli': {
    id: 'local-gemini-cli',
    name: 'Gemini CLI',
    kind: 'acp',
    cmd: 'gemini',
    args: ['--acp'],
    railOrder: 19,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'gemini',
    signedIn: { fallback: { type: 'file', parts: ['.gemini', 'oauth_creds.json'], jsonKeys: ['access_token', 'refresh_token'] } },
  },
  'local-antigravity': {
    id: 'local-antigravity',
    name: 'Antigravity',
    kind: 'acp',
    cmd: 'agy',
    args: ['acp'],
    modelsArgs: ['models'],
    railOrder: 3,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    cwdPerProcess: true,
    sessionPerProcess: true,
    fingerprintedMcpAlias: true,
    modes: {
      'read-only': ['default'],
      'workspace-write': ['accept-edits'],
      'danger-full-access': ['auto'],
    },
    signIn: 'agy login',
    signedIn: {
      type: 'macKeychain',
      entries: [
        { service: 'gemini', account: 'antigravity-unified' },
        { service: 'gemini', account: 'antigravity' },
      ],
      fallback: {
        type: 'file',
        parts: ['.gemini', 'antigravity-cli', 'antigravity-oauth-token'],
        jsonKeys: ['refresh_token', 'token'],
        fallback: {
          type: 'file',
          parts: ['.gemini', 'antigravity-acp', 'acp_token.json'],
          jsonKeys: ['refresh_token', 'token'],
        },
      },
    },
  },
  'local-opencode': {
    id: 'local-opencode',
    name: 'OpenCode',
    kind: 'acp',
    cmd: 'opencode',
    args: ['acp'],
    env: { OPENCODE_CLIENT: 'acp', OPENCODE_ENABLE_QUESTION_TOOL: 'false' },
    modelsArgs: ['models', '--verbose'],
    railOrder: 5,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'opencode auth login',
  },
  'local-opencode2': {
    id: 'local-opencode2',
    name: 'OpenCode 2',
    kind: 'acp',
    cmd: 'opencode2',
    args: ['acp'],
    env: { OPENCODE_CLIENT: 'acp', OPENCODE_ENABLE_QUESTION_TOOL: 'false' },
    railOrder: 11,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'opencode2 auth login',
  },
  'local-omp': {
    id: 'local-omp',
    name: 'OMP',
    kind: 'acp',
    cmd: 'omp',
    args: ['acp'],
    env: { PI_NO_PTY: '1' },
    railOrder: 6,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'omp login',
  },
  'local-hermes': {
    id: 'local-hermes',
    name: 'Hermes',
    kind: 'acp',
    cmd: 'hermes',
    args: ['acp'],
    versionArgs: ['acp', '--version'],
    modes: {
      'read-only': ['ask'],
      'workspace-write': ['workspace_session'],
      'danger-full-access': ['session'],
    },
    railOrder: 9,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'danger-full-access'],
    signIn: 'hermes login',
  },
  'local-cline': {
    id: 'local-cline',
    name: 'Cline',
    kind: 'acp',
    cmd: 'cline',
    args: ['--acp'],
    env: { CLINE_SESSION_BACKEND_MODE: 'local' },
    railOrder: 22,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'cline auth',
  },
  'local-kilo': {
    id: 'local-kilo',
    name: 'Kilo Code',
    kind: 'acp',
    cmd: 'kilo',
    cmds: ['kilo', 'kilocode'],
    args: ['acp'],
    railOrder: 16,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'kilo auth',
  },
  'local-mimo-code': {
    id: 'local-mimo-code',
    name: 'MiMo Code',
    kind: 'acp',
    cmd: 'mimo',
    args: ['acp'],
    env: { MIMOCODE_ENABLE_QUESTION_TOOL: 'false' },
    modelsArgs: ['models', '--verbose'],
    railOrder: 17,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'mimo auth login',
  },
  'local-goose': {
    id: 'local-goose',
    name: 'Goose',
    kind: 'acp',
    cmd: 'goose',
    args: ['acp'],
    railOrder: 15,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    signIn: 'goose configure',
  },
  'local-grok-cli': {
    id: 'local-grok-cli',
    name: 'Grok Build',
    kind: 'acp',
    cmd: 'grok',
    args: ['agent', 'stdio'],
    railOrder: 4,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'grok login',
  },
  'local-kimi-cli': {
    id: 'local-kimi-cli',
    name: 'Kimi CLI',
    kind: 'acp',
    cmd: 'kimi',
    args: ['acp'],
    railOrder: 12,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    signIn: 'kimi login',
  },
  'local-qwen-code': {
    id: 'local-qwen-code',
    name: 'Qwen Code',
    kind: 'acp',
    cmd: 'qwen',
    args: ['--acp'],
    railOrder: 21,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    signIn: 'qwen',
    signedIn: { fallback: { type: 'file', parts: ['.qwen', 'oauth_creds.json'], jsonKeys: ['access_token'] } },
  },
  'local-codebuddy': {
    id: 'local-codebuddy',
    name: 'CodeBuddy',
    kind: 'acp',
    cmd: 'codebuddy',
    cmds: ['codebuddy', 'codebuddy-code', 'cbc'],
    args: ['--acp'],
    railOrder: 24,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    // CodeBuddy ACP binds a single project directory per process and drops responses
    // on prior sessions once the same process handles a second session/new.
    cwdPerProcess: true,
    sessionPerProcess: true,
    signIn: 'codebuddy login',
    signedIn: {
      fallback: {
        type: 'appDataFile',
        parts: ['CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info'],
        loggedOutMarker: '.logged-out',
      },
    },
  },
  'local-dsh-cli': {
    id: 'local-dsh-cli',
    name: 'DeepSeek Harness',
    kind: 'acp',
    cmd: 'dsh',
    args: ['acp'],
    refusedVersionIsAnotherProgram: true,
    railOrder: 26,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'dsh login',
  },
  'local-qoder': {
    id: 'local-qoder',
    name: 'Qoder',
    kind: 'acp',
    cmd: 'qodercli',
    cmds: ['qodercli', 'qoder', ...QODER_CN_COMMANDS],
    args: ['--acp'],
    modelsArgs: ['--list-models'],
    railOrder: 27,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'qodercli',
    signInBy: Object.fromEntries(QODER_CN_COMMANDS.map(command => [command, 'qoderclicn'])),
    signedInBy: Object.fromEntries(QODER_CN_COMMANDS.map(command => [command, QODER_CN_SIGN_IN])),
    signedIn: { type: 'file', parts: ['.qoder', '.auth', 'user'] },
  },
  'local-minimax-code': {
    id: 'local-minimax-code',
    name: 'MiniMax Code',
    kind: 'acp',
    cmd: 'mcode',
    args: ['acp'],
    railOrder: 18,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    signIn: 'mcode auth',
  },
  'local-glm-cli': {
    id: 'local-glm-cli',
    name: 'GLM Agent',
    kind: 'acp',
    cmd: 'glm-acp-agent',
    args: [],
    railOrder: 30,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'glm-acp-agent',
  },
  'local-kiro-cli': {
    id: 'local-kiro-cli',
    name: 'Kiro CLI',
    kind: 'acp',
    cmd: 'kiro-cli',
    args: ['acp'],
    railOrder: 13,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'kiro-cli login',
  },
  'local-factory-droid': {
    id: 'local-factory-droid',
    name: 'Factory Droid',
    kind: 'acp',
    cmd: 'droid',
    args: ['exec', '--output-format', 'acp-daemon'],
    railOrder: 20,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    signIn: 'droid login',
  },
  'local-auggie': {
    id: 'local-auggie',
    name: 'Auggie',
    kind: 'acp',
    cmd: 'auggie',
    args: ['--acp'],
    railOrder: 14,
    permissionModes: [],
    signIn: 'auggie login',
  },
  'local-mistral-vibe': {
    id: 'local-mistral-vibe',
    name: 'Mistral Vibe',
    kind: 'acp',
    cmd: 'vibe-acp',
    args: [],
    railOrder: 31,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'vibe login',
  },
  'local-junie': {
    id: 'local-junie',
    name: 'Junie',
    kind: 'acp',
    cmd: 'junie',
    args: ['--acp=true'],
    railOrder: 32,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'junie login',
  },
  'local-pi': {
    id: 'local-pi',
    name: 'Pi',
    kind: 'pi',
    cmd: 'pi',
    args: ['--mode', 'rpc'],
    railOrder: 7,
    permissionModes: [],
    signIn: 'pi',
    signedIn: { fallback: { type: 'file', parts: ['.pi', 'agent', 'auth.json'], jsonNonEmptyObject: true } },
  },
  'local-muse': {
    id: 'local-muse',
    name: 'Muse',
    kind: 'muse',
    cmd: 'muse',
    args: ['serve'],
    env: { MUSE_NO_AUTO_UPDATE: '1', MUSE_LOGIN: '0', MUSE_LAUNCHER_INSTALL: '0' },
    railOrder: 25,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'],
    signIn: 'muse login',
  },
  'local-zcode': {
    id: 'local-zcode',
    name: 'ZCode',
    kind: 'zcode',
    cmd: 'zcode',
    args: ['app-server', '--stdio'],
    railOrder: 28,
    permissionModes: ['read-only', 'ask', 'workspace-write', 'danger-full-access'],
    signIn: 'zcode login',
  },
  'local-iflow': {
    id: 'local-iflow',
    name: 'iFlow',
    kind: 'acp',
    cmd: 'iflow',
    args: ['--experimental-acp'],
    railOrder: 33,
    permissionModes: ['read-only', 'ask', 'danger-full-access'],
    signIn: 'iflow login',
  },
})

export function customRoute(id) {
  return `${CUSTOM_PREFIX}${id}`
}

export function profileRoute(baseRoute, profileId) {
  return `${baseRoute}${PROFILE_SEPARATOR}${profileId}`
}

export function splitProfileRoute(route) {
  if (typeof route !== 'string') return null
  const idx = route.indexOf(PROFILE_SEPARATOR)
  if (idx <= 0 || idx === route.length - 1) return null
  const baseRoute = route.slice(0, idx)
  const profileId = route.slice(idx + 1)
  if (!ENGINES[baseRoute] || !PROFILE_ID_RE.test(profileId)) return null
  return { baseRoute, profileId }
}

export function baseRouteOf(route) {
  return splitProfileRoute(route)?.baseRoute ?? route
}

export const DEFAULT_CUSTOM_ACP_PERMISSION_MODES = Object.freeze(['read-only', 'ask', 'danger-full-access'])

export function supportedPermissionModesForRoute(route) {
  if (typeof route !== 'string' || route === '') return null
  const base = baseRouteOf(route)
  const spec = Object.hasOwn(ENGINES, base) ? ENGINES[base] : undefined
  if (spec) {
    return Array.isArray(spec.permissionModes) ? spec.permissionModes : null
  }
  if (route.startsWith(CUSTOM_PREFIX) && route.length > CUSTOM_PREFIX.length) {
    return DEFAULT_CUSTOM_ACP_PERMISSION_MODES
  }
  return null
}

export function engineRailOrder(route) {
  if (typeof route !== 'string' || route === '') return 999
  const base = baseRouteOf(route)
  const spec = Object.hasOwn(ENGINES, base) ? ENGINES[base] : undefined
  return typeof spec?.railOrder === 'number' ? spec.railOrder : 900
}

export function isLocalAgentRoute(route) {
  if (typeof route !== 'string' || route === '') return false
  if (Object.hasOwn(ENGINES, route)) return true
  if (route.startsWith(CUSTOM_PREFIX) && route.length > CUSTOM_PREFIX.length) return true
  return splitProfileRoute(route) !== null
}

const VALID_CMD_RE = /^(?:\/|~\/|[A-Za-z]:[\\/]|[\w.-]+$)/u

export function validateCustom({ name, command, args } = {}) {
  const cleanName = String(name ?? '').trim()
  if (!cleanName || cleanName.length > 40) {
    return { error: 'Agent name must be 1 to 40 characters.' }
  }
  const cleanCmd = String(command ?? '').trim()
  if (!cleanCmd || /\s/u.test(cleanCmd) || /[\0\r\n]/u.test(cleanCmd) || !VALID_CMD_RE.test(cleanCmd)) {
    return { error: 'Command must be a single program name or executable path without spaces.' }
  }
  const rawArgs = Array.isArray(args)
    ? args
    : (typeof args === 'string' && args.trim() !== '' ? args.trim().split(/\s+/u) : [])
  const cleanArgs = []
  for (const item of rawArgs) {
    const piece = String(item ?? '').trim()
    if (!piece) continue
    if (/[\0\r\n]/u.test(piece)) {
      return { error: 'Arguments cannot contain null bytes or line breaks.' }
    }
    cleanArgs.push(piece)
  }
  return { name: cleanName, command: cleanCmd, args: cleanArgs }
}

export function slugifyProfileId(name) {
  const slug = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[^a-z0-9]+|-+$/gu, '')
    .slice(0, 32)
  return PROFILE_ID_RE.test(slug) ? slug : `p-${Date.now().toString(36).slice(-6)}`
}

export function canonicalizeProfileDir(dirPath, { home = homedir(), platform = process.platform } = {}) {
  if (typeof dirPath !== 'string') return ''
  let raw = dirPath.trim()
  if (!raw || /[\u0000-\u001f\u007f]/u.test(raw)) return ''
  if (raw === '~') raw = home
  else if (raw.startsWith('~/') || raw.startsWith('~\\')) raw = join(home, raw.slice(2))
  if (!isAbsolute(raw)) return ''
  const resolved = resolve(raw)
  const remainder = []
  let probe = resolved
  while (true) {
    try {
      lstatSync(probe)
      const realBase = realpathSync(probe)
      const finalPath = remainder.length > 0 ? join(realBase, ...remainder.reverse()) : realBase
      return platform === 'win32' ? finalPath.toLowerCase() : finalPath
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'EINVAL') throw err
      const parent = dirname(probe)
      if (parent === probe) {
        return platform === 'win32' ? resolved.toLowerCase() : resolved
      }
      remainder.push(probe.slice(parent.length).replace(/^[\\/]+/u, ''))
      probe = parent
    }
  }
}

export function validateProfileEnv(env) {
  if (env === undefined || env === null) return { env: {} }
  if (typeof env !== 'object' || Array.isArray(env)) {
    return { error: 'Profile environment variables must be a key-value map.' }
  }
  const clean = {}
  for (const [k, v] of Object.entries(env)) {
    if (!ENV_KEY_RE.test(k)) {
      return { error: `Invalid environment variable name "${k}".` }
    }
    if (isBlockedProfileEnvKey(k)) {
      return { error: `Environment variable "${k}" cannot be overridden on a local profile.` }
    }
    if (typeof v !== 'string' || /[\0\r\n]/u.test(v)) {
      return { error: `Environment variable "${k}" must be a single-line string.` }
    }
    clean[k] = v
  }
  return { env: clean }
}

function dirsOverlap(a, b, platform = process.platform) {
  if (!a || !b) return false
  if (a === b) return true
  const s = platform === 'win32' ? '\\' : sep
  const prefixA = a.endsWith(s) ? a : `${a}${s}`
  const prefixB = b.endsWith(s) ? b : `${b}${s}`
  return a.startsWith(prefixB) || b.startsWith(prefixA)
}

export function validateProfileDirUnique(candidateDir, {
  baseRoute,
  profiles = [],
  excludeRoute,
  homeDir = homedir(),
  platform = process.platform,
  env = process.env,
} = {}) {
  const canon = canonicalizeProfileDir(candidateDir, { home: homeDir, platform })
  if (!canon) return { error: 'Profile directory must be a clean absolute path without control characters.' }
  const canonHome = canonicalizeProfileDir(homeDir, { home: homeDir, platform })
  const canonRoot = canonicalizeProfileDir(platform === 'win32' ? 'C:\\' : '/', { home: homeDir, platform })
  if (canon === canonHome || canon === canonRoot) {
    return { error: 'Profile directory cannot be the user home directory or filesystem root.' }
  }
  const engine = ENGINES[baseRoute]
  if (engine?.defaultConfigDir) {
    const globalDir = canonicalizeProfileDir(join(homeDir, ...engine.defaultConfigDir), { home: homeDir, platform })
    if (dirsOverlap(canon, globalDir, platform)) {
      return { error: `Profile directory cannot overlap ${engine.name}'s default global directory.` }
    }
  }
  if (engine?.profileEnv && env?.[engine.profileEnv]) {
    const hostEnvDir = canonicalizeProfileDir(env[engine.profileEnv], { home: homeDir, platform })
    if (hostEnvDir && dirsOverlap(canon, hostEnvDir, platform)) {
      return { error: `Profile directory cannot overlap host ${engine.profileEnv}.` }
    }
  }
  for (const other of profiles) {
    if (!other || profileRoute(other.baseRoute, other.id) === excludeRoute) continue
    if (!other.configDir) continue
    const otherCanon = canonicalizeProfileDir(other.configDir, { home: homeDir, platform })
    if (dirsOverlap(canon, otherCanon, platform)) {
      return { error: `Profile directory overlaps existing profile "${other.name}".` }
    }
  }
  return { configDir: canon }
}

export function validateProfile({
  baseRoute,
  id,
  name,
  configDir,
  env,
  profiles = [],
  retiredProfiles = [],
  reservedProfileIds = new Set(),
  profilesRoot,
  homeDir = homedir(),
  platform = process.platform,
  hostEnv = process.env,
} = {}) {
  const engine = ENGINES[baseRoute]
  if (!engine || !engine.supportsProfiles || !engine.profileEnv) {
    return { error: 'Selected CLI does not support isolated profiles.' }
  }
  const cleanName = String(name ?? '').trim()
  if (!cleanName || cleanName.length > 32) {
    return { error: 'Profile name must be 1 to 32 characters.' }
  }
  const profileId = typeof id === 'string' && id.trim() !== '' ? id.trim() : slugifyProfileId(cleanName)
  if (!PROFILE_ID_RE.test(profileId)) {
    return { error: 'Profile ID must be lowercase alphanumeric, dash, or underscore (1-32 chars).' }
  }
  const route = profileRoute(baseRoute, profileId)
  if (profiles.some(p => p && profileRoute(p.baseRoute, p.id) === route)) {
    return { error: `Profile "${route}" already exists.` }
  }
  if (retiredProfiles.includes(route) || reservedProfileIds.has(route)) {
    return { error: `Profile "${route}" was previously used or retired and cannot be reused.` }
  }
  const rawDir = typeof configDir === 'string' && configDir.trim() !== ''
    ? configDir.trim()
    : join(profilesRoot ?? join(homeDir, '.omnimux-cli-profiles'), `${engine.id}-${profileId}`)
  const dirCheck = validateProfileDirUnique(rawDir, {
    baseRoute,
    profiles,
    excludeRoute: route,
    homeDir,
    platform,
    env: hostEnv,
  })
  if (dirCheck.error) return { error: dirCheck.error }
  const envCheck = validateProfileEnv(env)
  if (envCheck.error) return { error: envCheck.error }
  return {
    profile: {
      id: profileId,
      baseRoute,
      route,
      name: cleanName,
      profileEnv: engine.profileEnv,
      configDir: dirCheck.configDir,
      ...(Object.keys(envCheck.env).length > 0 ? { env: envCheck.env } : {}),
    },
  }
}

export function ensureProfileDir(configDir) {
  mkdirSync(configDir, { recursive: true, mode: 0o700 })
  return configDir
}

function quotePosix(value) {
  return `'${String(value).replace(/'/gu, "'\"'\"'")}'`
}

const executableCommand = (path, platform = process.platform) => {
  if (typeof path !== 'string') return undefined
  const base = (platform === 'win32' ? win32 : posix).basename(path)
  const name = base.replace(/\.(cmd|exe|bat|com)$/i, '')
  return platform === 'win32' ? name.toLowerCase() : name
}

export const MIN_ANTIGRAVITY_UNIFIED_VERSION = '1.5.30'
const CLI_SEMVER_RE = /(?:^|[^\dA-Za-z.])v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?(?=$|[^\dA-Za-z+.-])/u

export function parseCliSemver(version) {
  if (typeof version !== 'string' || version.trim() === '') return null
  const m = CLI_SEMVER_RE.exec(version)
  if (m === null) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  }
}

export function compareCliSemver(a, b) {
  const pa = typeof a === 'string' ? parseCliSemver(a) : a
  const pb = typeof b === 'string' ? parseCliSemver(b) : b
  if (!pa || !pb) return null
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1
  const aPre = pa.prerelease
  const bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1
  const len = Math.max(aPre.length, bPre.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1
    if (i >= bPre.length) return 1
    const ai = aPre[i]
    const bi = bPre[i]
    if (ai === bi) continue
    const aNum = /^\d+$/.test(ai)
    const bNum = /^\d+$/.test(bi)
    if (aNum && bNum) return Number(ai) < Number(bi) ? -1 : 1
    if (aNum) return -1
    if (bNum) return 1
    return ai < bi ? -1 : 1
  }
  return 0
}

export function antigravityUnifiedLoginAvailable(version) {
  const parsed = parseCliSemver(version)
  if (parsed === null) return false
  return compareCliSemver(parsed, MIN_ANTIGRAVITY_UNIFIED_VERSION) >= 0
}

export function antigravitySignInCommand(version, fallback) {
  const parsed = parseCliSemver(version)
  if (parsed === null) return fallback
  return compareCliSemver(parsed, MIN_ANTIGRAVITY_UNIFIED_VERSION) >= 0 ? 'agy login' : 'agy acp --login'
}

function legacyAntigravityVersion(version) {
  const parsed = parseCliSemver(version)
  return parsed !== null && compareCliSemver(parsed, MIN_ANTIGRAVITY_UNIFIED_VERSION) < 0
}

function withoutUnifiedAntigravityCredentials(check) {
  if (!check || typeof check !== 'object') return check
  const next = { ...check }
  if (Array.isArray(check.entries)) {
    next.entries = check.entries.filter(e => e?.account !== 'antigravity-unified')
  }
  if (check.fallback) {
    next.fallback = withoutUnifiedAntigravityCredentials(check.fallback)
  }
  return next
}

export function signedInFor(spec, path, { platform = process.platform, version } = {}) {
  const check = spec?.signedInBy?.[executableCommand(path, platform)] ?? spec?.signedIn
  if (spec?.id === 'local-antigravity' && legacyAntigravityVersion(version)) {
    return withoutUnifiedAntigravityCredentials(check)
  }
  return check
}

export function signInFor(spec, pathOrOpts, opts = {}) {
  const path = typeof pathOrOpts === 'string' ? pathOrOpts : (pathOrOpts?.executable ?? pathOrOpts?.path)
  const resolvedOpts = typeof pathOrOpts === 'object' && pathOrOpts !== null ? pathOrOpts : opts
  const { configDir, profileEnv, platform = process.platform, version } = resolvedOpts
  let baseCmd = spec?.signInBy?.[executableCommand(path, platform)] ?? spec?.signIn ?? spec?.cmd ?? ''
  if (spec?.id === 'local-antigravity') {
    baseCmd = antigravitySignInCommand(version, baseCmd)
  }
  if (!configDir || !profileEnv) return baseCmd
  if (platform === 'win32') {
    const escaped = String(configDir).replace(/'/gu, "''")
    return `$__p=$env:${profileEnv}; $env:${profileEnv}='${escaped}'; try { ${baseCmd} } finally { $env:${profileEnv}=$__p }`
  }
  return `${profileEnv}=${quotePosix(configDir)} ${baseCmd}`
}

export function acpModeCandidates(spec, preset) {
  if (spec?.modes && Array.isArray(spec.modes[preset])) {
    return spec.modes[preset]
  }
  if (preset === 'read-only') return ['ask', 'plan', 'read-only', 'readonly']
  if (preset === 'workspace-write') return ['accept-edits', 'accept_edits', 'acceptEdits']
  if (preset === 'danger-full-access') return ['bypass', 'bypassPermissions', 'bypass-permissions', 'yolo', 'full-access', 'auto-approve']
  return []
}
