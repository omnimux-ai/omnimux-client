import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateMediaCostGuard } from '../media/cost-guard.js'
import { findMediaModel } from '../media/catalog.js'
import { splitRoutingCandidate } from '../media/collect.js'

export const DEFAULT_COST_THRESHOLD_POINTS = 50
export const DEFAULT_BATCH_THRESHOLD = 4
export const SECRET_PATH_DENIED_CODE = 'secret-path-denied'

const FILE_OR_SHELL_TOOL_NAMES = new Set([
  'read',
  'write',
  'edit',
  'multi_edit',
  'patch',
  'glob',
  'grep',
  'search',
  'find',
  'ls',
  'bash',
  'shell',
  'exec',
  'run_command',
  'run_shell',
  'terminal',
  'cat',
  'head',
  'tail',
  'read_file',
  'write_file',
  'edit_file',
  'display_file',
  'view_file',
])

const SHELL_TOOL_NAMES = new Set([
  'bash',
  'shell',
  'exec',
  'run_command',
  'run_shell',
  'terminal',
])

const PATH_ARG_KEYS = new Set([
  'path',
  'file_path',
  'filePath',
  'filePaths',
  'paths',
  'dir',
  'directory',
  'cwd',
  'target',
  'sourcePath',
  'sourcePaths',
  'mediaPaths',
  'coverPath',
  'dest',
  'appendix_dest',
  'previewDest',
  'worstFrameDest',
  'pattern',
  'pathOrUrl',
  'video',
  'video_url',
  'image',
  'image_tail',
  'image_urls',
  'subject_images',
  'references',
  'audio',
  'document',
  'mediaUrl',
  'videoUrl',
  'imageUrl',
  'audioUrl',
  'originalUrl',
  'remakeUrl',
  'refVideoUrl',
  'fileUrl',
  'linkUrl',
  'files',
  'source',
])

const SHELL_ARG_KEYS = new Set(['command', 'cmd', 'script'])

const NON_PATH_CONTENT_KEYS = new Set([
  'content',
  'old_string',
  'new_string',
  'oldstring',
  'newstring',
  'replacement',
  'targetcontent',
  'replacementcontent',
  'text',
  'body',
  'message',
  'description',
  'prompt',
  'caption',
  'title',
  'query',
  'toolsummary',
  'summary',
  'reason',
  'note',
  'notes',
])

const PROTECTED_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.pypirc',
  '.netrc',
  '.npmrc',
  '.git-credentials',
])

const SAFE_ENV_SUFFIXES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
  '.env.schema',
  '.env.defaults',
])

const SENSITIVE_EXTENSIONS = [
  '.pem',
  '.p12',
  '.pfx',
  '.p8',
  '.jks',
  '.keystore',
  '.ppk',
  '.kdbx',
  '.key',
  '.keychain',
  '.keychain-db',
]
const SAFE_KEY_SUFFIXES = ['.key.example', '.key.sample', '.key.template']

const PRIVATE_KEY_BASENAMES = new Set([
  'id_rsa',
  'id_ed25519',
  'id_ed25519_sk',
  'id_ecdsa',
  'id_ecdsa_sk',
  'id_dsa',
])

const DSH_SENSITIVE_DIRS = new Set([
  'credentials',
  'tokens',
  'cookies',
  'secrets',
])

const DSH_SENSITIVE_FILE_RE = /^(tokens\.json|auth\.json|token\.json|credentials(\..+)?|cookies(\..+)?|session[-_]?secret(\..+)?|oauth.*\.json|api[-_]?key.*|secrets?\..+|.*\.pat|\.dsh-viewer-asset-key|\.omnimux-video-preview-key|ext-bridge-token|\.credentials\.yaml)$/i

const SHELL_CMD_PREFIX = '(?:^|[;&|()\\r\\n]\\s*)(?:\\/[^\\s]*\\/|sudo(?:\\s+-[a-zA-Z]+)*\\s+|command\\s+|exec\\s+|(?:ba)?sh\\s+-c\\s+["\']|[A-Za-z_][A-Za-z0-9_]*=\\S+\\s+)*'

const SHELL_EXFIL_PATTERNS = [
  { label: 'printenv', re: new RegExp(`${SHELL_CMD_PREFIX}printenv(?:\\s|$|["'])`, 'i') },
  { label: 'env dump', re: new RegExp(`${SHELL_CMD_PREFIX}env(?:\\s+(?:-0|--null))?\\s*(?:$|[\\r\\n|>;]|&&|\\|\\||["'])`, 'i') },
  { label: 'export -p', re: new RegExp(`${SHELL_CMD_PREFIX}export\\s+-p(?:\\s|$|["'])`, 'i') },
  { label: 'proc environ', re: /\/proc\/[^/\s]+\/environ\b/i },
  { label: '1password cli', re: /(?:^|[;&|()\r\n]\s*)(?:\/[^\s]*\/)?op(?:\s+--?[a-z-]+(?:\s+[^\s;&|()]+)?)*\s+(?:read|item\s+get|inject|run)(?:\s|$)/i },
  { label: 'keychain lookup', re: /(?:^|[;&|()\r\n]\s*)(?:\/[^\s]*\/)?security(?:\s+-[a-z]+)*\s+find-(?:generic|internet)-password(?:\s|$)/i },
]

const LIVE_SOCIAL_PUBLISH_ACTIONS = new Set([
  'confirm_publish',
  'publish_now',
  'schedule_publish',
  'reschedule',
  'retry_task',
  'resume_paused',
])

const MEDIA_TOOL_CAPABILITIES = new Map([
  ['omnimux_image_submit', 'image'],
  ['omnimux_video_submit', 'video'],
  ['omnimux_audio_submit', 'audio'],
])

const BYOK_GROUP_RE = /^byok-/i

function toPosix(value) {
  return String(value).replaceAll('\\', '/')
}

function stripQuotes(value) {
  return value.replace(/^['"`]+|['"`]+$/g, '')
}

/** Collapse inline empty quotes and shell-escaped literal chars (e.g. `.e""nv` -> `.env`). */
function deobfuscateShellText(value) {
  return String(value)
    .replace(/""|''/g, '')
    .replace(/\\([a-zA-Z0-9._~/-])/g, '$1')
}

function expandTokenPath(raw, { homeDir, dshHomeDir, cwd }) {
  let token = stripQuotes(String(raw || '').trim())
  if (!token) return ''
  token = toPosix(token)
  const normHome = toPosix(homeDir).replace(/\/+$/, '')
  const normDshHome = toPosix(dshHomeDir).replace(/\/+$/, '')
  token = token
    .replace(/\$env:DSH_HOME\b/gi, normDshHome)
    .replace(/%DSH_HOME%/gi, normDshHome)
    .replace(/\$\{DSH_HOME\}/g, normDshHome)
    .replace(/\$DSH_HOME(?=\/|$)/g, normDshHome)
    .replace(/\$env:(?:USERPROFILE|HOME)\b/gi, normHome)
    .replace(/%USERPROFILE%/gi, normHome)
    .replace(/\$\{HOME\}/g, normHome)
    .replace(/\$HOME(?=\/|$)/g, normHome)
  if (token === '~') token = normHome
  else if (token.startsWith('~/')) token = `${normHome}/${token.slice(2)}`

  if (!token.startsWith('/') && !/^[a-zA-Z]:\//.test(token) && cwd) {
    token = `${toPosix(cwd).replace(/\/+$/, '')}/${token}`
  }
  return posix.normalize(token)
}

function isUnderDir(candidate, baseDir) {
  if (!candidate || !baseDir) return false
  const c = toPosix(candidate).replace(/\/+$/, '')
  const b = toPosix(baseDir).replace(/\/+$/, '')
  return c === b || c.startsWith(`${b}/`)
}

function isSensitiveEnvBase(base) {
  if (base === '.env' || base === '*.env') return true
  if (base.startsWith('.env.')) return !SAFE_ENV_SUFFIXES.has(base)
  if (base.startsWith('*.env.')) return !SAFE_ENV_SUFFIXES.has(base.slice(1))
  return false
}

function checkNormalizedPath(normPath, dshHomeDir) {
  if (!normPath) return null
  const lower = normPath.toLowerCase()
  const segments = lower.split('/').filter(Boolean)
  const base = segments.length > 0 ? segments[segments.length - 1] : ''

  for (const seg of segments) {
    if (PROTECTED_SEGMENTS.has(seg)) {
      return `protected path segment "${seg}"`
    }
  }

  if (lower === '.docker/config.json' || lower.endsWith('/.docker/config.json')) {
    return 'docker credential config'
  }
  if (
    lower === 'library/keychains'
    || lower.startsWith('library/keychains/')
    || lower.includes('/library/keychains')
  ) {
    return 'OS keychain path'
  }
  if (isSensitiveEnvBase(base)) {
    return `environment secret file "${base}"`
  }
  if (PRIVATE_KEY_BASENAMES.has(base)) {
    return `private key "${base}"`
  }
  for (const ext of SENSITIVE_EXTENSIONS) {
    if (base.endsWith(ext)) {
      if (ext === '.key' && SAFE_KEY_SUFFIXES.some((safe) => base.endsWith(safe))) continue
      return `sensitive key material "${base}"`
    }
  }

  const normDshHome = toPosix(dshHomeDir).replace(/\/+$/, '').toLowerCase()
  let dshSubpath = null
  if (isUnderDir(lower, normDshHome)) {
    dshSubpath = lower.slice(normDshHome.length).replace(/^\/+/, '')
  } else {
    const markerIdx = lower.indexOf('/.dsh/')
    if (markerIdx !== -1) {
      dshSubpath = lower.slice(markerIdx + '/.dsh/'.length)
    } else if (lower.startsWith('.dsh/')) {
      dshSubpath = lower.slice('.dsh/'.length)
    }
  }

  if (dshSubpath !== null) {
    const dshSegs = dshSubpath.split('/').filter(Boolean)
    const dshBase = dshSegs.length > 0 ? dshSegs[dshSegs.length - 1] : ''
    if (dshSegs.some((seg) => DSH_SENSITIVE_DIRS.has(seg))) {
      return 'DSH credential directory'
    }
    if (dshBase && DSH_SENSITIVE_FILE_RE.test(dshBase)) {
      return `DSH credential file "${dshBase}"`
    }
  }

  return null
}

function tokenizeShell(command) {
  const tokens = []
  const rawCommand = String(command)
  const cleaned = deobfuscateShellText(rawCommand)
  const quoteStripped = rawCommand.replace(/['"]/g, '')
  // Keep raw command so Windows backslash separators survive alongside deobfuscated and quote-stripped forms.
  const baseVariants = [rawCommand, cleaned, quoteStripped]
  const variants = []
  for (const variant of baseVariants) {
    variants.push(variant)
    if (variant.includes('$(') || variant.includes('`')) {
      variants.push(variant.replace(/\$\(([^)]*)\)/g, ' $1 ').replace(/`([^`]*)`/g, ' $1 '))
    }
  }
  const re = /(?:"[^"]*"|'[^']*'|[^\s;&|()<>\r\n]+)/g
  for (const variant of variants) {
    for (const match of variant.matchAll(re)) {
      const raw = stripQuotes(match[0])
      if (!raw) continue
      tokens.push(raw)
      const eqIdx = raw.indexOf('=')
      if (eqIdx > 0 && eqIdx < raw.length - 1) {
        tokens.push(raw.slice(eqIdx + 1))
      }
      if (raw.includes(' ')) {
        for (const inner of raw.split(/\s+/)) {
          if (inner) tokens.push(stripQuotes(inner))
        }
      }
    }
  }
  return tokens
}

function unwrapWrappedLocalPath(value, { dshHomeDir, cwd } = {}) {
  const trimmed = String(value || '').trim()
  if (!trimmed) return null
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed)
    } catch {
      return trimmed.slice('file://'.length)
    }
  }
  if (/^asset:\/\//i.test(trimmed)) {
    const raw = trimmed.slice('asset://'.length)
    const slashIdx = raw.indexOf('/')
    const scope = (slashIdx === -1 ? raw : raw.slice(0, slashIdx)).trim()
    const subpath = slashIdx === -1 ? '' : raw.slice(slashIdx + 1)
    if (!scope || !dshHomeDir) return null
    if (scope === 'artifact') return posix.join(toPosix(dshHomeDir), 'omnimux', 'assets', 'artifacts', toPosix(subpath))
    if (scope === 'tmp') return posix.join(toPosix(dshHomeDir), 'omnimux', 'assets', 'tmp', toPosix(subpath))
    if (scope === 'workspace') return cwd ? posix.join(toPosix(cwd), toPosix(subpath)) : toPosix(subpath)
    return posix.join(toPosix(dshHomeDir), 'omnimux', 'assets', scope, toPosix(subpath))
  }
  let parsed = null
  try {
    if (trimmed.startsWith('/omnimux-workflow/api/local-file?')
      || trimmed.startsWith('/api/local-file?')
      || trimmed.startsWith('/omnimux-viewer/asset?')
      || /^(?:https?:|\/\/)/i.test(trimmed)) {
      parsed = new URL(trimmed, 'http://127.0.0.1')
    }
  } catch {
    return null
  }
  if (!parsed) return null
  if (parsed.pathname === '/omnimux-workflow/api/local-file' || parsed.pathname === '/api/local-file') {
    const raw = parsed.searchParams.get('path')
    return raw ? raw : null
  }
  if (parsed.pathname === '/omnimux-viewer/asset') {
    const encoded = parsed.searchParams.get('p')
    if (!encoded) return null
    try {
      return Buffer.from(encoded, 'base64url').toString('utf8')
    } catch {
      return null
    }
  }
  return null
}

function checkStringForSecretViolation(value, { isShell, homeDir, dshHomeDir, cwd }) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null

  if (isShell) {
    const normalizedCmd = deobfuscateShellText(trimmed)
    for (const pattern of SHELL_EXFIL_PATTERNS) {
      if (pattern.re.test(trimmed) || pattern.re.test(normalizedCmd)) {
        return `shell secret access (${pattern.label})`
      }
    }
    for (const token of tokenizeShell(trimmed)) {
      if (token.startsWith('-') && !token.includes('/') && !token.includes('\\')) continue
      const expanded = expandTokenPath(token, { homeDir, dshHomeDir, cwd })
      const hit = checkNormalizedPath(expanded, dshHomeDir)
      if (hit) return hit
    }
    return null
  }

  const unwrapped = unwrapWrappedLocalPath(trimmed, { dshHomeDir, cwd })
  if (unwrapped) {
    const unwrappedExpanded = expandTokenPath(unwrapped, { homeDir, dshHomeDir, cwd })
    const unwrappedHit = checkNormalizedPath(unwrappedExpanded, dshHomeDir)
    if (unwrappedHit) return unwrappedHit
  }

  const expanded = expandTokenPath(trimmed, { homeDir, dshHomeDir, cwd })
  return checkNormalizedPath(expanded, dshHomeDir)
}

function collectArgStrings(value, { includePath, isShellContext, out }) {
  if (typeof value === 'string') {
    if (includePath || isShellContext) out.push({ text: value, isShell: isShellContext })
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectArgStrings(item, { includePath, isShellContext, out })
    }
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (NON_PATH_CONTENT_KEYS.has(key.toLowerCase())) continue
      const childIsShell = SHELL_ARG_KEYS.has(key) || isShellContext
      const childIncludePath = PATH_ARG_KEYS.has(key) || includePath
      if (child && typeof child === 'object') {
        collectArgStrings(child, { includePath: childIncludePath, isShellContext: childIsShell, out })
      } else if (typeof child === 'string' && (childIncludePath || childIsShell)) {
        out.push({ text: child, isShell: childIsShell })
      }
    }
  }
}

function makeSecretDenyDecision(violation) {
  return {
    kind: 'deny',
    reason: `Blocked access to protected credential or secret path (${violation})`,
    info: {
      name: 'OmnimuxSecurityGuard',
      code: SECRET_PATH_DENIED_CODE,
      retryable: false,
      remediation: 'Do not read, write, or print local credentials, private keys, tokens, or cookies. Ask the user to handle secret checks or configure an authorized secret reference.',
    },
  }
}

function isDryRun(args) {
  return args?.dry_run === true || args?.dryRun === true
}

function isResumeOnlyMediaCall(args) {
  return (typeof args?.task_id === 'string' && args.task_id.trim().length > 0)
    || (typeof args?.task_ref === 'string' && args.task_ref.trim().length > 0)
}

/**
 * Resolve a media cost quote from either a catalog view wrapper (`{ snapshot, ... }`)
 * or a raw snapshot, supporting inline `model@wireGroup` syntax and BYOK groups.
 * Fails closed (`priceStatus: 'unknown'`) when snapshot or model cannot be resolved.
 *
 * @param {{
 *   catalogView: unknown,
 *   capability: string,
 *   args: Record<string, any>,
 *   sessionModelId?: string | null,
 * }} params
 */
export function evaluateCatalogMediaCost({ catalogView, capability, args = {}, sessionModelId = null }) {
  const snapshot = catalogView && typeof catalogView === 'object' && 'snapshot' in catalogView
    ? catalogView.snapshot
    : catalogView
  const explicitArgModel = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : ''
  let candidateSessionModel = typeof sessionModelId === 'string' && sessionModelId.trim() ? sessionModelId.trim() : ''
  if (!explicitArgModel && candidateSessionModel && snapshot) {
    const pinnedBase = splitRoutingCandidate(candidateSessionModel).modelId
    if (pinnedBase && !findMediaModel(capability, pinnedBase, snapshot)) {
      const otherKinds = ['image', 'video', 'audio'].filter((other) => other !== capability)
      if (otherKinds.some((other) => Boolean(findMediaModel(other, pinnedBase, snapshot)))) {
        candidateSessionModel = ''
      }
    }
  }
  const rawModel = explicitArgModel || candidateSessionModel
  const split = splitRoutingCandidate(rawModel)
  const modelId = split.modelId
  const explicitGroup = typeof args.group === 'string' && args.group.trim() ? args.group.trim() : null
  if (explicitGroup && split.group && explicitGroup.toLowerCase() !== split.group.toLowerCase()) {
    return {
      priceStatus: 'unknown',
      pointsEstimate: null,
      unitPoints: null,
      count: 1,
      billingMode: null,
      groupRatio: null,
      wireGroup: explicitGroup,
      pointsNote: 'conflicting-routing-groups',
    }
  }
  const wireGroup = explicitGroup ?? split.group
  const isByok = Boolean(wireGroup && BYOK_GROUP_RE.test(wireGroup))

  if (isByok) {
    return evaluateMediaCostGuard({
      capability,
      route: { providerId: 'byok', modelId, ...(wireGroup ? { group: wireGroup, candidates: [`${modelId}@${wireGroup}`] } : {}) },
      guardPlan: { byok: true },
      input: args,
      snapshot,
    })
  }

  if (!snapshot || !modelId) {
    return {
      priceStatus: 'unknown',
      pointsEstimate: null,
      unitPoints: null,
      count: 1,
      billingMode: null,
      groupRatio: null,
      wireGroup,
      pointsNote: !snapshot ? 'catalog-snapshot-unavailable' : 'model-unresolved',
    }
  }

  return evaluateMediaCostGuard({
    capability,
    route: {
      providerId: 'omnimux',
      modelId,
      ...(wireGroup ? { group: wireGroup, candidates: [`${modelId}@${wireGroup}`] } : {}),
    },
    guardPlan: {},
    input: args,
    snapshot,
  })
}

/**
 * Host `tools/pre-execute` guard enforcing three runtime policies:
 * 1. Hard deny private credentials, keys, env files, and secret shell dumps.
 * 2. Approval ask (`{ kind: 'ask' }`) for live external social publish calls
 *    (`omnimux_publish_create` exempts `dry_run: true`; `social_publish_manage`
 *    has no server-side dry-run and stays strictly gated).
 * 3. Approval ask (`{ kind: 'ask' }`) for high-cost, large-batch, non-finite, or
 *    unknown-cost media submits.
 *
 * Returning `{ kind: 'ask' }` delegates approval routing and fail-closed
 * enforcement (`'allowed-once'` only grant) directly to DSH `ToolsService.serviceAsk()`.
 *
 * @param {{
 *   homeDir?: string,
 *   dshHomeDir?: string,
 *   costThresholdPoints?: number,
 *   batchThreshold?: number,
 *   confirmPaidMedia?: boolean,
 *   evaluateMediaCost?: (exec: object, capability: string) => unknown | Promise<unknown>,
 *   evaluateWorkflowRunCost?: (exec: object) => unknown | Promise<unknown>,
 *   interactiveConfirm?: {
 *     canPrompt?: (sessionId: string) => boolean,
 *     requestConfirmation?: (request: object, opts?: { signal?: AbortSignal }) => Promise<{ decision: string, guidance?: string, remembered?: boolean }>,
 *   },
 *   logger?: { warn?: Function },
 * }} [options]
 */
export function createRuntimeSecurityGuard(options = {}) {
  const homeDir = options.homeDir || homedir()
  const dshHomeDir = options.dshHomeDir || process.env.DSH_HOME || join(homeDir, '.dsh')
  const costThresholdPoints = typeof options.costThresholdPoints === 'number' && Number.isFinite(options.costThresholdPoints) && options.costThresholdPoints >= 0
    ? options.costThresholdPoints
    : DEFAULT_COST_THRESHOLD_POINTS
  const batchThreshold = typeof options.batchThreshold === 'number' && Number.isFinite(options.batchThreshold) && options.batchThreshold >= 1
    ? Math.floor(options.batchThreshold)
    : DEFAULT_BATCH_THRESHOLD
  const confirmPaidMedia = options.confirmPaidMedia === true
  const evaluateMediaCost = typeof options.evaluateMediaCost === 'function' ? options.evaluateMediaCost : null
  const evaluateWorkflowRunCost = typeof options.evaluateWorkflowRunCost === 'function' ? options.evaluateWorkflowRunCost : null
  const interactiveConfirm = options.interactiveConfirm ?? null

  async function maybeAskInteractive(exec, confirmMeta) {
    const sessionId = typeof exec?.agent?.session?.id === 'string' ? exec.agent.session.id.trim() : ''
    if (
      interactiveConfirm
      && typeof interactiveConfirm.canPrompt === 'function'
      && typeof interactiveConfirm.requestConfirmation === 'function'
      && interactiveConfirm.canPrompt(sessionId)
    ) {
      const outcome = await interactiveConfirm.requestConfirmation({
        ...confirmMeta,
        sessionId,
        toolName: typeof exec?.name === 'string' ? exec.name.trim() : '',
        callId: typeof exec?.callId === 'string' ? exec.callId : '',
      }, { signal: exec?.signal })
      if (outcome?.decision === 'allow') return null
      if (outcome?.decision === 'cancel') return { kind: 'cancel' }
      const guidance = typeof outcome?.guidance === 'string' ? outcome.guidance.trim() : ''
      return {
        kind: 'deny',
        reason: guidance
          ? `用户拒绝本次执行并给出调整要求：${guidance}`
          : '用户拒绝执行本次操作',
        info: {
          name: 'OmnimuxInteractiveConfirm',
          code: 'USER_REJECTED_WITH_GUIDANCE',
          retryable: Boolean(guidance),
        },
      }
    }
    return {
      kind: 'ask',
      reason: confirmMeta.fallbackReason,
      displayReason: confirmMeta.fallbackDisplayReason,
    }
  }

  async function evaluatePreExecute(exec) {
    if (exec?.signal?.aborted) return { kind: 'cancel' }
    const toolName = typeof exec?.name === 'string' ? exec.name.trim() : ''
    const lowerTool = toolName.toLowerCase()
    const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}

    const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : ''
    const isShellTool = SHELL_TOOL_NAMES.has(lowerTool)
    const isFileOrShellTool = FILE_OR_SHELL_TOOL_NAMES.has(lowerTool)
    const strings = []
    collectArgStrings(args, {
      includePath: isFileOrShellTool,
      isShellContext: isShellTool,
      out: strings,
    })
    if (isFileOrShellTool && typeof args.args === 'string') {
      strings.push({ text: args.args, isShell: isShellTool })
    }

    for (const entry of strings) {
      const violation = checkStringForSecretViolation(entry.text, {
        isShell: entry.isShell,
        homeDir,
        dshHomeDir,
        cwd,
      })
      if (violation) return makeSecretDenyDecision(violation)
    }

    // Rule 2: exempt omnimux_publish_create only when dry_run=true (server-side preflight enforced in createPost);
    // social_publish_manage does not implement dry_run and stays strictly approval-gated.
    if (toolName === 'omnimux_publish_create' && !isDryRun(args)) {
      const provider = typeof args.provider === 'string' && args.provider.trim() ? args.provider.trim() : 'unknown'
      const accountCount = Array.isArray(args.account_ids) ? args.account_ids.length : 0
      const reason = `Live external publish via ${toolName} (provider: ${provider}, accounts: ${accountCount}) requires explicit user approval.`
      return maybeAskInteractive(exec, {
        riskKind: 'live-publish',
        tone: 'danger',
        title: '确认公开发布到社媒账号',
        subtitle: '发布完成后外部用户将立即看到该内容',
        specs: [
          { label: '目标平台', value: provider, tone: 'danger' },
          { label: '账号数量', value: `${accountCount} 个账号`, tone: 'danger' },
          { label: '会话记住策略', value: '不可记住（每次必须人工确认）' },
        ],
        riskNote: '高风险对外发布操作强制关闭本会话自动放行选项',
        allowRemember: false,
        approveLabel: '确认公开发布',
        approveDanger: true,
        placeholder: '例如：先存为草稿，修改标题后再发布',
        fallbackReason: reason,
        fallbackDisplayReason: {
          en: `Approve live external publish via ${toolName} (${provider}, ${accountCount} account(s))`,
          zh: `确认执行外部平台发布（${provider}，${accountCount} 个账号）`,
        },
      })
    }

    if (toolName === 'social_publish_manage') {
      const action = typeof args.action === 'string' ? args.action.trim() : ''
      if (LIVE_SOCIAL_PUBLISH_ACTIONS.has(action)) {
        const platform = typeof args.platform === 'string' && args.platform.trim() ? args.platform.trim() : 'unspecified'
        const accountCount = Array.isArray(args.accountIds)
          ? args.accountIds.length
          : (typeof args.accountId === 'string' && args.accountId.trim() ? 1 : 0)
        const reason = `Live publish action "${action}" via ${toolName} (platform: ${platform}, accounts: ${accountCount}) requires explicit user approval.`
        return maybeAskInteractive(exec, {
          riskKind: 'live-publish',
          tone: 'danger',
          title: '确认执行社媒发布操作',
          subtitle: `当前动作：${action}`,
          specs: [
            { label: '目标平台', value: platform, tone: 'danger' },
            { label: '账号数量', value: `${accountCount} 个账号`, tone: 'danger' },
            { label: '会话记住策略', value: '不可记住（每次必须人工确认）' },
          ],
          riskNote: '高风险对外发布操作强制关闭本会话自动放行选项',
          allowRemember: false,
          approveLabel: '确认执行发布',
          approveDanger: true,
          placeholder: '例如：先保存草稿或调整发布时间',
          fallbackReason: reason,
          fallbackDisplayReason: {
            en: `Approve live social publish action "${action}" (${platform}, ${accountCount} account(s))`,
            zh: `确认执行社媒发布动作 ${action}（${platform}，${accountCount} 个账号）`,
          },
        })
      }
    }

    const mediaCapability = MEDIA_TOOL_CAPABILITIES.get(toolName)
    if (mediaCapability && !isDryRun(args) && !isResumeOnlyMediaCall(args)) {
      const capabilityLabel = mediaCapability === 'video' ? '视频' : (mediaCapability === 'audio' ? '音频' : '图片')
      const rawBatch = args.n ?? args.count
      if (rawBatch !== undefined && rawBatch !== null) {
        const batchNum = Number(rawBatch)
        if (!Number.isFinite(batchNum) || batchNum < 0) {
          return maybeAskInteractive(exec, {
            riskKind: 'media-unknown-cost',
            tone: 'warn',
            title: `确认${capabilityLabel}生成参数`,
            subtitle: '提交数量无效或非有限值',
            specs: [
              { label: '媒体类型', value: capabilityLabel },
              { label: '提交数量', value: String(rawBatch), tone: 'warn' },
              { label: '预估消耗', value: '未获取实时报价', tone: 'warn' },
            ],
            riskNote: '参数异常无法预先核算费用，已关闭会话记住选项',
            allowRemember: false,
            approveLabel: '知晓并继续',
            placeholder: '例如：请改为明确生成 1 条后再提交',
            fallbackReason: `Media generation via ${toolName} specified an invalid or non-finite count (${String(rawBatch)}); explicit user approval required.`,
            fallbackDisplayReason: {
              en: `Approve media generation with invalid/non-finite count (${String(rawBatch)})`,
              zh: `本次媒体生成数量无效或非有限值（${String(rawBatch)}），需人工确认`,
            },
          })
        }
        const batchSize = Math.floor(batchNum)
        if (batchSize >= batchThreshold) {
          const reason = `Batch media generation via ${toolName} (count: ${batchSize} >= threshold ${batchThreshold}) requires explicit user approval.`
          return maybeAskInteractive(exec, {
            riskKind: 'media-cost',
            tone: 'warn',
            title: `确认批量${capabilityLabel}生成`,
            subtitle: `本次将一次性发起 ${batchSize} 个付费任务`,
            specs: [
              { label: '媒体类型', value: capabilityLabel },
              { label: '任务数量', value: `${batchSize} 项` },
              { label: '自动放行阈值', value: `${batchThreshold} 项` },
            ],
            riskNote: `本次数量达到批量确认阈值 ${batchThreshold} 项`,
            allowRemember: true,
            grantKey: `media-gen:${mediaCapability}`,
            approveLabel: '批准执行',
            placeholder: '例如：先生成 1 条看效果，确认后再批量出片',
            fallbackReason: reason,
            fallbackDisplayReason: {
              en: `Approve batch generation of ${batchSize} media item(s) (threshold ${batchThreshold})`,
              zh: `确认批量生成 ${batchSize} 项媒体内容（阈值 ${batchThreshold}）`,
            },
          })
        }
      }

      const maxPointsRaw = args.max_points ?? args.maxPoints
      const hasMaxPointsArg = maxPointsRaw !== undefined && maxPointsRaw !== null
      let hasFiniteMaxPoints = false
      if (hasMaxPointsArg) {
        const maxPointsNum = Number(maxPointsRaw)
        if (!Number.isFinite(maxPointsNum) || maxPointsNum < 0) {
          return maybeAskInteractive(exec, {
            riskKind: 'media-unknown-cost',
            tone: 'warn',
            title: `确认${capabilityLabel}生成预算`,
            subtitle: '点数上限无效或非有限值',
            specs: [
              { label: '媒体类型', value: capabilityLabel },
              { label: '点数上限', value: String(maxPointsRaw), tone: 'warn' },
              { label: '预估消耗', value: '未获取实时报价', tone: 'warn' },
            ],
            riskNote: '上限参数异常无法核验费用，已关闭会话记住选项',
            allowRemember: false,
            approveLabel: '知晓并继续',
            placeholder: '例如：设置合理的积分上限后重试',
            fallbackReason: `Media generation via ${toolName} specified an invalid or non-finite max_points (${String(maxPointsRaw)}); explicit user approval required.`,
            fallbackDisplayReason: {
              en: `Approve media generation with invalid/non-finite max_points (${String(maxPointsRaw)})`,
              zh: `本次媒体生成点数上限无效或非有限值（${String(maxPointsRaw)}），需人工确认`,
            },
          })
        }
        hasFiniteMaxPoints = true
        if (maxPointsNum > costThresholdPoints) {
          const reason = `Media generation via ${toolName} allows max_points=${maxPointsNum} above approval threshold ${costThresholdPoints}.`
          return maybeAskInteractive(exec, {
            riskKind: 'media-cost',
            tone: 'warn',
            title: `确认高额${capabilityLabel}生成上限`,
            subtitle: `本次允许最高消耗 ${maxPointsNum} 积分`,
            specs: [
              { label: '媒体类型', value: capabilityLabel },
              { label: '积分上限', value: `${maxPointsNum} 积分`, tone: 'warn' },
              { label: '自动放行阈值', value: `${costThresholdPoints} 积分` },
            ],
            riskNote: `本次预算上限超过会话阈值 ${costThresholdPoints} 积分`,
            allowRemember: true,
            grantKey: `media-gen:${mediaCapability}`,
            estimatedPoints: maxPointsNum,
            approveLabel: '批准执行',
            placeholder: '例如：把预算上限调低后再生成',
            fallbackReason: reason,
            fallbackDisplayReason: {
              en: `Approve high media budget limit (${maxPointsNum} pts, threshold ${costThresholdPoints} pts)`,
              zh: `确认高额媒体生成上限（${maxPointsNum} 点，阈值 ${costThresholdPoints} 点）`,
            },
          })
        }
      }

      if (evaluateMediaCost) {
        let quote
        try {
          quote = await evaluateMediaCost(exec, mediaCapability)
        } catch (error) {
          options.logger?.warn?.('omnimux: media cost evaluation failed during pre-execute guard', {
            tool: toolName,
            message: error instanceof Error ? error.message : String(error),
          })
          return maybeAskInteractive(exec, {
            riskKind: 'media-unknown-cost',
            tone: 'warn',
            title: '未获取到实时报价',
            subtitle: '继续执行将按上游通道实际账单计费',
            specs: [
              { label: '媒体类型', value: capabilityLabel },
              { label: '预估消耗', value: '未获取实时报价', tone: 'warn' },
            ],
            riskNote: '未能核验实时积分消耗，未显示为 0 积分',
            allowRemember: false,
            approveLabel: '知晓并继续',
            placeholder: '例如：改用目录内已标价的模型',
            fallbackReason: `Unable to verify estimated cost for ${toolName}; explicit user approval required (fail-closed).`,
            fallbackDisplayReason: {
              en: `Unable to verify estimated cost for ${toolName}; approval required`,
              zh: '无法核验本次媒体生成预估费用，需人工确认后执行',
            },
          })
        }
        if (exec?.signal?.aborted) return { kind: 'cancel' }
        if (quote && quote.priceStatus === 'quoted' && Number.isFinite(quote.pointsEstimate) && quote.pointsEstimate > costThresholdPoints) {
          const reason = `Media generation via ${toolName} estimated at ${quote.pointsEstimate} points (above threshold ${costThresholdPoints}) requires explicit user approval.`
          const count = Number.isFinite(quote.count) && quote.count > 0 ? quote.count : 1
          return maybeAskInteractive(exec, {
            riskKind: 'media-cost',
            tone: 'warn',
            title: `确认${capabilityLabel}生成费用`,
            subtitle: `本次将发起 ${count} 个付费任务`,
            specs: [
              { label: '媒体类型', value: capabilityLabel },
              { label: '任务数量', value: `${count} 项` },
              { label: '预估消耗', value: `${quote.pointsEstimate} 积分`, tone: 'warn' },
              { label: '自动放行阈值', value: `${costThresholdPoints} 积分` },
            ],
            riskNote: `本次费用超过会话自动放行阈值 ${costThresholdPoints} 积分`,
            allowRemember: true,
            grantKey: `media-gen:${mediaCapability}`,
            estimatedPoints: quote.pointsEstimate,
            priceStatus: 'quoted',
            approveLabel: '批准执行',
            placeholder: '例如：先生成 1 条更低分辨率版本看效果',
            fallbackReason: reason,
            fallbackDisplayReason: {
              en: `Approve high-cost media generation (~${quote.pointsEstimate} pts, threshold ${costThresholdPoints} pts)`,
              zh: `确认高额媒体生成（预估 ${quote.pointsEstimate} 点，阈值 ${costThresholdPoints} 点）`,
            },
          })
        }
        const allowUnknown = args.allow_unknown_cost === true || args.allowUnknownCost === true
        if (quote && quote.priceStatus === 'unknown' && !allowUnknown && !hasFiniteMaxPoints) {
          const reason = `Media generation via ${toolName} has unknown pricing without max_points; explicit user approval required.`
          const modelLabel = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : '未指定模型'
          return maybeAskInteractive(exec, {
            riskKind: 'media-unknown-cost',
            tone: 'warn',
            title: '未获取到实时报价',
            subtitle: '继续执行将按上游通道实际账单计费',
            specs: [
              { label: '模型与渠道', value: modelLabel },
              { label: '媒体类型', value: capabilityLabel },
              { label: '预估消耗', value: '未获取实时报价', tone: 'warn' },
            ],
            riskNote: '无法在生成前核验准确积分消耗，未显示为 0 积分',
            allowRemember: false,
            priceStatus: 'unknown',
            approveLabel: '知晓并继续',
            placeholder: '例如：改用官方目录里已明码标价的模型',
            fallbackReason: reason,
            fallbackDisplayReason: {
              en: `Approve media generation with unknown pricing and no max_points`,
              zh: '本次媒体生成模型价格未知且未设点数上限，需人工确认后执行',
            },
          })
        }
        if (confirmPaidMedia && quote && quote.priceStatus === 'quoted' && Number.isFinite(quote.pointsEstimate) && quote.pointsEstimate > 0) {
          const count = Number.isFinite(quote.count) && quote.count > 0 ? quote.count : 1
          const modelLabel = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : '默认模型'
          return maybeAskInteractive(exec, {
            riskKind: 'media-cost',
            tone: 'warn',
            title: `确认${capabilityLabel}生成`,
            subtitle: `本次将发起 ${count} 个付费生成任务`,
            specs: [
              { label: '模型与渠道', value: modelLabel },
              { label: '媒体类型', value: capabilityLabel },
              { label: '任务数量', value: `${count} 项` },
              { label: '预估消耗', value: `${quote.pointsEstimate} 积分` },
            ],
            riskNote: '单次付费生成需先确认；勾选下方选项后，本会话内小额同类生成将不再重复提示',
            allowRemember: true,
            grantKey: `media-gen-single:${mediaCapability}`,
            estimatedPoints: quote.pointsEstimate,
            priceStatus: 'quoted',
            approveLabel: '批准生成',
            placeholder: '例如：先调整提示词或改用更低分辨率',
            fallbackReason: `Paid media generation via ${toolName} estimated at ${quote.pointsEstimate} points (${count} item(s)) requires explicit user approval.`,
            fallbackDisplayReason: {
              en: `Approve paid media generation (~${quote.pointsEstimate} pts, ${count} item(s))`,
              zh: `确认发起付费${capabilityLabel}生成（${count} 项，预估 ${quote.pointsEstimate} 积分）`,
            },
          })
        }
      }
    }

    if (toolName === 'workflow_run' && args.dry_run !== true && args.execution_id === undefined) {
      const maxPointsRaw = args.max_points
      const hasMaxPointsArg = maxPointsRaw !== undefined && maxPointsRaw !== null
      let highMaxPoints = null
      if (hasMaxPointsArg) {
        if (typeof maxPointsRaw !== 'number' || !Number.isFinite(maxPointsRaw) || maxPointsRaw < 0) {
          return maybeAskInteractive(exec, {
            riskKind: 'media-unknown-cost',
            tone: 'warn',
            title: '确认工作流运行预算',
            subtitle: '点数上限无效或非有限值',
            specs: [
              { label: '点数上限', value: String(maxPointsRaw), tone: 'warn' },
              { label: '预估消耗', value: '未获取实时报价', tone: 'warn' },
            ],
            riskNote: '上限参数异常无法核验费用，已关闭会话记住选项',
            allowRemember: false,
            approveLabel: '知晓并继续',
            placeholder: '例如：设置合理的积分上限或先执行 dry_run 预估',
            fallbackReason: `Workflow run via ${toolName} specified an invalid or non-finite max_points (${String(maxPointsRaw)}); explicit user approval required.`,
            fallbackDisplayReason: {
              en: `Approve workflow run with invalid/non-finite max_points (${String(maxPointsRaw)})`,
              zh: `本次工作流运行点数上限无效或非有限值（${String(maxPointsRaw)}），需人工确认`,
            },
          })
        }
        if (maxPointsRaw > costThresholdPoints) {
          highMaxPoints = maxPointsRaw
        }
      }

      const askWorkflowCostUnknown = (detailReason, extraSpecs = []) => maybeAskInteractive(exec, {
        riskKind: 'media-unknown-cost',
        tone: 'warn',
        title: '未获取到工作流实时报价',
        subtitle: '继续执行将按画布内实际媒体生成节点计费',
        specs: [
          ...extraSpecs,
          { label: '预估消耗', value: '未获取实时报价', tone: 'warn' },
        ],
        riskNote: '无法在运行前核验准确积分消耗，已关闭会话记住选项',
        allowRemember: false,
        priceStatus: 'unknown',
        approveLabel: '知晓并继续',
        placeholder: '例如：先使用 dry_run 检查节点配置或改用已标价模型',
        fallbackReason: detailReason,
        fallbackDisplayReason: {
          en: 'Unable to verify estimated cost for workflow_run; approval required',
          zh: '无法核验本次工作流运行预估费用，需人工确认后执行',
        },
      })

      if (!evaluateWorkflowRunCost) {
        return askWorkflowCostUnknown('Unable to verify estimated cost for workflow_run (estimator unavailable); explicit user approval required (fail-closed).')
      }

      let quote
      try {
        quote = await evaluateWorkflowRunCost(exec)
      } catch (error) {
        options.logger?.warn?.('omnimux: workflow cost evaluation failed during pre-execute guard', {
          tool: toolName,
          message: error instanceof Error ? error.message : String(error),
        })
        return askWorkflowCostUnknown('Unable to verify estimated cost for workflow_run; explicit user approval required (fail-closed).')
      }
      if (exec?.signal?.aborted) return { kind: 'cancel' }
      if (!quote || typeof quote !== 'object' || typeof quote.status !== 'string') {
        return askWorkflowCostUnknown('Workflow cost estimator returned an invalid payload; explicit user approval required (fail-closed).')
      }
      if (quote.status === 'exempt' || quote.status === 'invalid' || quote.status === 'free') {
        return null
      }
      if (quote.status !== 'quoted' && quote.status !== 'unknown') {
        return askWorkflowCostUnknown(`Workflow cost estimator returned unrecognized status "${quote.status}"; explicit user approval required (fail-closed).`)
      }

      const mediaNodeCount = quote.mediaNodeCount
      const mediaUnitCount = quote.mediaUnitCount === undefined ? mediaNodeCount : quote.mediaUnitCount
      const totalKnownPoints = quote.totalKnownPoints
      const unknownCostNodes = quote.unknownCostNodes
      if (
        !Number.isInteger(mediaNodeCount) || mediaNodeCount < 0
        || (quote.status === 'quoted' && mediaNodeCount === 0)
        || !Number.isInteger(mediaUnitCount) || mediaUnitCount < mediaNodeCount
        || typeof totalKnownPoints !== 'number' || !Number.isFinite(totalKnownPoints) || totalKnownPoints < 0
        || !Array.isArray(unknownCostNodes)
      ) {
        return askWorkflowCostUnknown('Workflow cost estimate fields were incomplete or non-finite; explicit user approval required (fail-closed).')
      }

      const effectiveBatchSize = Math.max(mediaNodeCount, mediaUnitCount)
      const workspaceLabel = typeof quote.workspaceName === 'string' && quote.workspaceName.trim() ? quote.workspaceName.trim() : ''
      const mediaCountLabel = mediaUnitCount > mediaNodeCount
        ? `${mediaNodeCount} 个媒体节点（共 ${mediaUnitCount} 项输出）`
        : `${mediaNodeCount} 个媒体节点`
      const baseSpecs = [
        ...(workspaceLabel ? [{ label: '画布', value: workspaceLabel }] : []),
        { label: '媒体任务', value: mediaCountLabel },
      ]
      const hasUnknownCost = quote.status === 'unknown' || quote.priceStatus === 'unknown' || unknownCostNodes.length > 0
      if (hasUnknownCost) {
        const unknownCount = unknownCostNodes.length
        return maybeAskInteractive(exec, {
          riskKind: 'media-unknown-cost',
          tone: 'warn',
          title: '未获取到工作流实时报价',
          subtitle: '继续执行将按画布内实际媒体生成节点计费',
          specs: [
            ...baseSpecs,
            { label: '未标价节点', value: `${unknownCount} 个`, tone: 'warn' },
            {
              label: '预估消耗',
              value: totalKnownPoints > 0 ? `已知 ${totalKnownPoints} 积分 + 未获取实时报价` : '未获取实时报价',
              tone: 'warn',
            },
          ],
          riskNote: '无法在运行前核验准确积分消耗，已关闭会话记住选项',
          allowRemember: false,
          priceStatus: 'unknown',
          approveLabel: '知晓并继续',
          placeholder: '例如：先使用 dry_run 检查节点配置或改用已标价模型',
          fallbackReason: `Workflow run via ${toolName} has ${unknownCount} node(s) with unknown pricing (known subtotal: ${totalKnownPoints} pts, media items: ${effectiveBatchSize}); explicit user approval required.`,
          fallbackDisplayReason: {
            en: `Approve workflow run with ${unknownCount} unknown-price media node(s)`,
            zh: `本次工作流含 ${unknownCount} 个价格未知的媒体节点，需人工确认后执行`,
          },
        })
      }

      if (highMaxPoints !== null) {
        return maybeAskInteractive(exec, {
          riskKind: 'media-cost',
          tone: 'warn',
          title: '确认高额工作流预算上限',
          subtitle: `本次允许最高消耗 ${highMaxPoints} 积分`,
          specs: [
            ...baseSpecs,
            {
              label: '预估消耗',
              value: quote.priceStatus === 'byok' ? '外部 BYOK 通道计费' : `${totalKnownPoints} 积分`,
              ...(totalKnownPoints > costThresholdPoints ? { tone: 'warn' } : {}),
            },
            { label: '积分上限', value: `${highMaxPoints} 积分`, tone: 'warn' },
            { label: '自动放行阈值', value: `${costThresholdPoints} 积分` },
          ],
          riskNote: `本次预算上限超过会话阈值 ${costThresholdPoints} 积分`,
          allowRemember: true,
          grantKey: 'workflow-run',
          estimatedPoints: Math.max(highMaxPoints, totalKnownPoints),
          priceStatus: quote.priceStatus || 'quoted',
          approveLabel: '批准执行',
          placeholder: '例如：先调低预算上限或仅运行单个节点',
          fallbackReason: `Workflow run via ${toolName} allows max_points=${highMaxPoints} above approval threshold ${costThresholdPoints} (estimated ${totalKnownPoints} pts, ${effectiveBatchSize} media item(s)).`,
          fallbackDisplayReason: {
            en: `Approve high workflow budget limit (${highMaxPoints} pts, threshold ${costThresholdPoints} pts)`,
            zh: `确认高额工作流预算上限（${highMaxPoints} 点，阈值 ${costThresholdPoints} 点）`,
          },
        })
      }

      if (effectiveBatchSize >= batchThreshold) {
        return maybeAskInteractive(exec, {
          riskKind: 'media-cost',
          tone: 'warn',
          title: '确认批量运行工作流',
          subtitle: `本次画布将发起 ${effectiveBatchSize} 项付费媒体生成`,
          specs: [
            ...baseSpecs,
            {
              label: '预估消耗',
              value: quote.priceStatus === 'byok' ? '外部 BYOK 通道计费' : `${totalKnownPoints} 积分`,
              ...(totalKnownPoints > costThresholdPoints ? { tone: 'warn' } : {}),
            },
            { label: '自动放行阈值', value: `${batchThreshold} 项 / ${costThresholdPoints} 积分` },
          ],
          riskNote: `本次媒体生成数量达到批量确认阈值 ${batchThreshold} 项`,
          allowRemember: true,
          grantKey: 'workflow-run',
          estimatedPoints: totalKnownPoints,
          priceStatus: quote.priceStatus || 'quoted',
          approveLabel: '批准执行',
          placeholder: '例如：先仅运行第 1 个商品分支看效果，确认后再批量执行',
          fallbackReason: `Batch workflow run via ${toolName} (${effectiveBatchSize} media item(s) >= threshold ${batchThreshold}, estimated ${totalKnownPoints} pts) requires explicit user approval.`,
          fallbackDisplayReason: {
            en: `Approve batch workflow run (${effectiveBatchSize} media items, ~${totalKnownPoints} pts)`,
            zh: `确认批量运行工作流（${effectiveBatchSize} 项媒体任务，预估 ${totalKnownPoints} 点）`,
          },
        })
      }

      if (totalKnownPoints > costThresholdPoints) {
        return maybeAskInteractive(exec, {
          riskKind: 'media-cost',
          tone: 'warn',
          title: '确认工作流运行费用',
          subtitle: `本次画布将发起 ${effectiveBatchSize} 项付费媒体生成`,
          specs: [
            ...baseSpecs,
            { label: '预估消耗', value: `${totalKnownPoints} 积分`, tone: 'warn' },
            { label: '自动放行阈值', value: `${costThresholdPoints} 积分` },
          ],
          riskNote: `本次费用超过会话自动放行阈值 ${costThresholdPoints} 积分`,
          allowRemember: true,
          grantKey: 'workflow-run',
          estimatedPoints: totalKnownPoints,
          priceStatus: 'quoted',
          approveLabel: '批准执行',
          placeholder: '例如：先只跑单个节点或换低成本模型',
          fallbackReason: `Workflow run via ${toolName} estimated at ${totalKnownPoints} points (above threshold ${costThresholdPoints}) requires explicit user approval.`,
          fallbackDisplayReason: {
            en: `Approve high-cost workflow run (~${totalKnownPoints} pts, threshold ${costThresholdPoints} pts)`,
            zh: `确认高额工作流运行（预估 ${totalKnownPoints} 点，阈值 ${costThresholdPoints} 点）`,
          },
        })
      }

      if (confirmPaidMedia && quote.status === 'quoted' && quote.priceStatus !== 'byok' && totalKnownPoints > 0) {
        return maybeAskInteractive(exec, {
          riskKind: 'media-cost',
          tone: 'warn',
          title: '确认运行工作流生成',
          subtitle: `本次画布将发起 ${effectiveBatchSize} 项付费媒体生成`,
          specs: [
            ...baseSpecs,
            { label: '预估消耗', value: `${totalKnownPoints} 积分` },
          ],
          riskNote: '付费工作流运行需先确认；勾选下方选项后，本会话内小额工作流运行将不再重复提示',
          allowRemember: true,
          grantKey: 'workflow-run-single',
          estimatedPoints: totalKnownPoints,
          priceStatus: 'quoted',
          approveLabel: '批准执行',
          placeholder: '例如：先只跑单个节点或先用 dry_run 核对',
          fallbackReason: `Paid workflow run via ${toolName} estimated at ${totalKnownPoints} points (${effectiveBatchSize} media item(s)) requires explicit user approval.`,
          fallbackDisplayReason: {
            en: `Approve paid workflow run (~${totalKnownPoints} pts, ${effectiveBatchSize} media item(s))`,
            zh: `确认运行付费工作流（${effectiveBatchSize} 项媒体任务，预估 ${totalKnownPoints} 积分）`,
          },
        })
      }
    }

    return null
  }

  return Object.freeze({ evaluatePreExecute })
}

/**
 * Mount the runtime security guard earliest on `tools/pre-execute`.
 * Does not call `ctx.provide(...)`, keeping existing host service snapshots stable.
 *
 * @param {{ on?: Function, effect?: Function, logger?: { warn?: Function } }} ctx
 * @param {Parameters<typeof createRuntimeSecurityGuard>[0]} [options]
 * @returns {() => void}
 */
export function mountRuntimeSecurityGuard(ctx, options = {}) {
  if (typeof ctx?.on !== 'function') return () => {}
  const guard = createRuntimeSecurityGuard({ ...options, logger: options.logger ?? ctx.logger })
  const register = () => ctx.on(
    'tools/pre-execute',
    async (exec, next) => {
      const decision = await guard.evaluatePreExecute(exec)
      if (decision) return decision
      return next()
    },
    { prepend: true },
  )
  let off = null
  const disposeOnce = () => {
    const fn = off
    off = null
    if (typeof fn === 'function') fn()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      off = register() ?? null
      return disposeOnce
    }, 'omnimux: runtime security pre-execute guard')
    return disposeOnce
  }
  off = register() ?? null
  return disposeOnce
}
