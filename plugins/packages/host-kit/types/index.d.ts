import type { LookupAddress, LookupOneOptions, LookupAllOptions } from 'node:dns'

export declare const BLOCKED_HOSTNAMES: readonly string[]
export declare const BLOCKED_HOST_SUFFIXES: readonly string[]
export declare const REDIRECT_STATUSES: Set<number>
export declare const ALLOWED_PUBLIC_PORTS: Readonly<Record<'http:' | 'https:' | 'ws:' | 'wss:', number>>

export interface ParsedNumericIpv4 {
  bytes: number[]
  canonical: boolean
}

export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

export interface ResolvedPublicHost {
  url: URL
  host: string
  addresses: ResolvedAddress[]
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim?: boolean },
) => Promise<Array<string | { address: string; family?: number }>>

export interface ResolvePublicHostOptions {
  lookup?: DnsLookupFn
  allowPublicIpv6Literal?: boolean
  requireDotInHostname?: boolean
  enforceStandardPort?: boolean
  allowSyntheticProxy?: boolean | ((host: string) => boolean)
}

export function normalizeHostname(raw: unknown): string
export function expandIpv6Words(raw: unknown): number[] | null
export function parseNumericIpv4(host: string): ParsedNumericIpv4 | null
export function isAlternativeNumericIpv4(host: unknown): boolean
export function isBlockedIpv4Bytes(bytes: number[]): boolean
export function isBlockedIpv4(ip: unknown): boolean
export function isBlockedIpv6(raw: unknown): boolean
export function isBlockedIp(rawIp: unknown): boolean
export function isSyntheticProxyIpv4(address: unknown): boolean
export function isPrivateHostname(hostname: unknown, opts?: { allowPublicIpv6Literal?: boolean }): boolean
export function isAllowedPublicPort(protocol: unknown, port: unknown): boolean
export function isAllowedConnectPort(port: unknown): boolean

export function createPinnedLookup(
  addresses: ReadonlyArray<{ address: string; family: number }>,
): (
  hostname: string,
  options: LookupOneOptions | LookupAllOptions | ((err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void),
  callback?: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
) => void

export function resolvePublicHost(rawUrl: unknown, opts?: ResolvePublicHostOptions): Promise<ResolvedPublicHost>

export interface AtomicWriteCustomFs {
  mkdirSync: (path: string, opts?: { recursive?: boolean; mode?: number }) => unknown
  writeFileSync: (path: string, content: string | Buffer | Uint8Array, opts?: { mode?: number }) => unknown
  renameSync: (from: string, to: string) => unknown
  rmSync?: (path: string, opts?: { force?: boolean }) => unknown
  unlinkSync?: (path: string) => unknown
  chmodSync?: (path: string, mode: number) => unknown
}

export interface AtomicWriteOptions {
  mode?: number
  dirMode?: number
  fsync?: boolean
  retries?: number
  retryDelayMs?: number
  fs?: AtomicWriteCustomFs
}

export interface AtomicWriteJsonOptions extends AtomicWriteOptions {
  spaces?: number
  trailingNewline?: boolean
}

export function atomicWriteFileSync(filePath: string, content: string | Buffer | Uint8Array, opts?: AtomicWriteOptions): void
export function atomicWriteJsonSync(filePath: string, value: unknown, opts?: AtomicWriteJsonOptions): void
export function atomicWriteFile(filePath: string, content: string | Buffer | Uint8Array, opts?: Omit<AtomicWriteOptions, 'fs'>): Promise<void>
export function atomicWriteJson(filePath: string, value: unknown, opts?: Omit<AtomicWriteJsonOptions, 'fs'>): Promise<void>

export declare const BUNDLED_SKILL_RANK: number

export interface SkillInvocationPolicy {
  modelInvocable: boolean
  userInvocable: boolean
}

export interface BundledSkillEntry {
  name: string
  description: string
  whenToUse?: string
  invocation: SkillInvocationPolicy
  content: string
  path: string
  source: 'bundled'
  resourceBase: { kind: 'directory'; path: string }
}

export interface SkillFrontmatterResult {
  metadata: Record<string, string>
  body: string
}

export interface SkillRegistryLike {
  registerProvider?: (
    factory: () => {
      name: string
      list: () => Promise<Array<{
        name: string
        description: string
        whenToUse?: string
        path: string
        invocation: SkillInvocationPolicy
        source: 'bundled'
        provider: string
        rank: number
        resourceBase: { kind: 'directory'; path: string }
        locator: string
      }>>
      get: (candidate?: { name?: string }) => Promise<{
        name: string
        description: string
        whenToUse?: string
        path: string
        invocation: SkillInvocationPolicy
        source: 'bundled'
        provider: string
        resourceBase: { kind: 'directory'; path: string }
        content: string
      } | undefined>
    },
  ) => unknown
  register?: (entry: BundledSkillEntry) => unknown
}

export interface SkillContextLike {
  skills?: SkillRegistryLike
  get?: (name: string) => unknown
  inject?: (deps: string[], callback: (subCtx: { skills?: SkillRegistryLike; get?: (name: string) => unknown; effect?: (cb: () => unknown, label?: string) => unknown }) => void) => void
}

export function resolvePhysicalDir(dir: string): string
export function parseFrontmatterBoolean(raw: unknown): boolean | undefined
export function parseSkillFrontmatter(raw: string): SkillFrontmatterResult
export function parseInvocationPolicy(metadata: Record<string, unknown> | undefined | null): SkillInvocationPolicy
export function loadBundledSkills(opts: { skillsRoot: string; names: ReadonlyArray<string> }): BundledSkillEntry[]
export function registerBundledSkills(
  ctx: SkillContextLike | undefined | null,
  opts: { provider: string; rank?: number; skills: ReadonlyArray<BundledSkillEntry>; bindEffectDisposer?: boolean },
): void

export function resolveDshHome(homeDir?: string | null, env?: { DSH_HOME?: string }): string

export interface ByteRange {
  start: number
  end: number
}

export interface ByteRangeInvalid {
  invalid: true
}

export interface SendJsonOptions {
  headers?: Record<string, string>
  secretGuard?: (serialized: string) => boolean
  secretErrorBody?: unknown
  onSecretBlocked?: (info: { status: number; text: string }) => void
  omitBodyOn204?: boolean
  contentLength?: boolean
}

export interface ReadBodyOptions {
  maxBytes?: number
  checkContentLength?: boolean
  keepOpen?: boolean
  drainOnOverflow?: boolean
  destroyOnOverflow?: boolean
}

export interface ReadJsonBodyOptions extends ReadBodyOptions {
  emptyValue?: unknown
  onInvalidJson?: 'null' | 'throw'
}

export declare class HttpBodyError extends Error {
  readonly code: 'payload-too-large' | 'invalid-json'
  readonly limit?: number
  constructor(code: 'payload-too-large' | 'invalid-json', message: string, limit?: number)
}

export function hostRequestRejection(
  req: unknown,
  getConnection: (() => { requestRejection?: (req: any) => number | { status?: number } | undefined } | undefined) | undefined,
  peer?: unknown,
  opts?: { onError?: (err: unknown) => void },
): number | undefined

export function requestRejection(
  req: unknown,
  getConnection: (() => { requestRejection?: (req: any) => number | { status?: number } | undefined } | undefined) | undefined,
  peer?: unknown,
  opts?: { onError?: (err: unknown) => void },
): number | undefined

export function parseByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
  opts?: { strict?: boolean },
): ByteRange | ByteRangeInvalid | null

export function buildPreviewEtag(
  stream: { etag?: string; size?: number; mtimeMs?: number } | null | undefined,
): string | null

export function isPreviewNotModified(
  req: { method?: string; headers?: Record<string, string | string[] | undefined> } | null | undefined,
  etag: string | null | undefined,
): boolean

export function sendJson(res: unknown, status: number, body: unknown, opts?: SendJsonOptions): boolean
export function readRawBody(req: unknown, opts?: ReadBodyOptions): Promise<Buffer>
export function readJsonBody(req: unknown, opts?: ReadJsonBodyOptions): Promise<unknown>

export type ToolFieldSpec = Record<string, unknown> & { required?: boolean | string[] }

export interface ObjectParamsOptions {
  additionalProperties?: boolean
}

export interface JsonToolOutput {
  schema: { type: 'object'; additionalProperties: true }
  render: (_args: unknown, value: unknown) => Array<{ type: 'text'; text: string }>
}

export interface SanitizeLosslessJsonOptions {
  undefinedProperty?: 'omit' | 'null'
  nullishFallback?: unknown
}

export interface RequireConfirmOptions {
  message?: string
}

export interface ConfirmRequiredResult {
  ok: false
  error: 'confirmation-required'
  message: string
}

export function objectParams(
  fields: Record<string, ToolFieldSpec>,
  opts?: ObjectParamsOptions,
): Record<string, unknown>
export const JSON_TOOL_OUTPUT: JsonToolOutput
export function isLosslessJson(value: unknown, seen?: WeakSet<object>): boolean
export function sanitizeLosslessJson<T = unknown>(value: T, opts?: SanitizeLosslessJsonOptions): T
export function requireConfirm(
  confirm: unknown,
  actionLabel: string,
  opts?: RequireConfirmOptions,
): ConfirmRequiredResult | null

export declare const REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES: readonly string[]
export declare const TIKTOK_SHOP_CDN_SUFFIXES: readonly string[]
export function isReviewedSocialMediaCdnHost(hostname: unknown): boolean
export function isTikTokShopCdnHost(hostname: unknown): boolean
export function isTikTokShopProductUrl(url: unknown): boolean
export function extractTikTokShopProductId(value: unknown): string
export function extractTikTokShopRegion(value: unknown): string

export declare const CHROME_OVERRIDE_ENV_VARS: readonly string[]
export declare const MAC_CHROME_BINARIES: readonly string[]
export declare const LINUX_CHROME_BINARIES: readonly string[]
export declare const WINDOWS_CHROME_RELATIVE: readonly string[]
export declare const CHROME_PATH_COMMANDS: readonly string[]

export interface CandidateChromePathsOptions {
  homeDir?: string
  arch?: string
  pathDelimiter?: string
}

export interface LocateChromeBrowserOptions extends CandidateChromePathsOptions {
  platform?: string
  strictOverride?: boolean
  isFile?: (path: string) => boolean
  onWarning?: (err: unknown, target: string) => void
}

export interface LocateChromeBrowserAsyncOptions extends CandidateChromePathsOptions {
  platform?: string
  strictOverride?: boolean
  isFile?: (path: string) => boolean | Promise<boolean>
  onWarning?: (err: unknown, target: string) => void
}

export interface BuildHeadlessChromeArgsOptions {
  proxyServer?: string | null
  width?: number
  height?: number
  webgl?: boolean
  disableDevShmUsage?: boolean
  disableNonProxiedUdp?: boolean
  extraArgs?: ReadonlyArray<string>
}

export function candidateChromePaths(
  env?: NodeJS.ProcessEnv,
  platform?: string,
  opts?: CandidateChromePathsOptions,
): string[]

export function locateChromeBrowser(
  env?: NodeJS.ProcessEnv,
  opts?: LocateChromeBrowserOptions,
): string | null

export function locateChromeBrowserAsync(
  env?: NodeJS.ProcessEnv,
  opts?: LocateChromeBrowserAsyncOptions,
): Promise<string | null>

export function buildHeadlessChromeArgs(
  userDataDir: string,
  opts?: BuildHeadlessChromeArgsOptions,
): string[]

export declare const LOOPBACK_CDP_HOSTS: readonly string[]

export interface AssertLoopbackWsUrlOptions {
  createError?: (code: 'invalid-input' | 'insecure-endpoint', message: string, detail?: Record<string, unknown>) => Error
}

export interface DevToolsActivePortInfo {
  port: number
  wsPath: string
  wsUrl: string
}

export interface ParseDevToolsActivePortOptions {
  requireWsPath?: boolean
}

export interface ReadDevToolsActivePortOptions extends ParseDevToolsActivePortOptions {
  readFileImpl?: (file: string, encoding: 'utf8') => Promise<string>
  onWarning?: (err: unknown) => void
}

export interface WaitForDevToolsActivePortOptions extends ParseDevToolsActivePortOptions {
  budgetMs?: number
  pollMs?: number
  read?: (file: string) => string | Promise<string>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  signal?: AbortSignal | null
  child?: { exitCode?: number | null } | null
  createError?: (kind: 'aborted' | 'child-exited' | 'timeout', message: string, detail?: Record<string, unknown>) => Error
  onReadWarning?: (err: unknown) => void
  onAbortWarning?: (err: unknown) => void
}

export interface LoopbackCdpClientOptions {
  WebSocketImpl?: typeof WebSocket
  defaultTimeoutMs?: number
  forbiddenMethods?: ReadonlyArray<string>
  createError?: (kind: string, message: string, detail?: Record<string, unknown>) => Error
  onWarning?: (stage: string, err: unknown) => void
}

export interface LoopbackCdpClient {
  wsUrl: string | null
  ws: WebSocket
  open: (timeoutMs?: number) => Promise<void>
  send: (method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs?: number) => Promise<unknown>
  on: (method: string, handler: (payload: Record<string, unknown>) => void) => () => void
  onClose: (handler: (reason: string) => void) => () => void
  close: (reason?: string) => void
}

export interface OmniMuxToolDomainsService {
  isDomainActive: (scope: unknown, domain: string) => boolean
  isManagedOmniAgent: (scope: unknown) => boolean
  getActivatedDomains: (scope: unknown) => string[]
}

export function createDomainGatedPromptText(
  ctx: { get?: (name: string) => unknown } | null | undefined,
  domain: string,
  text: string | ((assemble?: { agent?: unknown; scope?: unknown }) => string),
): (assemble?: { agent?: unknown; scope?: unknown }) => string

export function assertLoopbackWsUrl(rawUrl: unknown, opts?: AssertLoopbackWsUrlOptions): string
export function parseDevToolsActivePort(rawText: unknown, opts?: ParseDevToolsActivePortOptions): DevToolsActivePortInfo | null
export function readDevToolsActivePort(portFile: string, opts?: ReadDevToolsActivePortOptions): Promise<DevToolsActivePortInfo | null>
export function waitForDevToolsActivePort(portFile: string, opts?: WaitForDevToolsActivePortOptions): Promise<DevToolsActivePortInfo>
export function createLoopbackCdpClient(wsOrUrl: string | WebSocket, opts?: LoopbackCdpClientOptions): LoopbackCdpClient

export const ALLOWED_MANAGED_MEDIA_MIME_BY_EXT: Readonly<Record<string, string>>

export interface ManagedMediaDirProviderOptions {
  scope: string
  roots?: string | Record<string, string>
  buckets?: Record<string, string>
  bucketField?: string
  urlPrefix?: string
  displayNameOf?: (rel: string, realPath: string, bucketName: string) => string
}

export interface ManagedMediaDirProvider {
  scope: string
  stat: (handle: Record<string, unknown>, auth?: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, unknown>>
  open: (handle: Record<string, unknown>, auth?: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, unknown>>
  resolvePath: (absPathOrUrl: string, auth?: Record<string, unknown>, signal?: AbortSignal) => Promise<{
    ok: boolean
    scope?: string
    handle?: Record<string, unknown>
    path?: string
    mimeType?: string
    displayName?: string
    reason?: string
    message?: string
  }>
}

export function sniffManagedMediaMime(head: Buffer, fileName: string): string | null
export function createManagedMediaDirProvider(options: ManagedMediaDirProviderOptions): ManagedMediaDirProvider

export const BILINGUAL_SYNONYM_GROUPS: readonly (readonly string[])[]

export interface CatalogSearchExpandedGroup {
  term: string
  synonyms: string[]
  isBigram: boolean
}

export interface ParsedBilingualQuery {
  raw: string
  normalized: string
  primaryTerms: string[]
  expandedGroups: CatalogSearchExpandedGroup[]
}

export interface CatalogSearchField {
  text?: unknown
  weight?: number
}

export interface CatalogSearchScore {
  score: number
  matchedTerms: string[]
}

export interface RankedCatalogEntry<T> {
  item: T
  score: number
  matchedTerms: string[]
}

export interface RankCatalogItemsOptions<T> {
  getFields: (item: T) => CatalogSearchField[]
  extraScore?: (item: T, parsed: ParsedBilingualQuery) => number
  tieBreaker?: (a: T, b: T) => number
  minScore?: number
}

export interface FacetCountEntry {
  id: string
  count: number
}

export function normalizeSearchText(input: unknown): string
export function tokenizeBilingualQuery(query: unknown): ParsedBilingualQuery
export function getBilingualFallbackQuery(query: unknown): string
export function scoreCatalogItem(fields: CatalogSearchField[], parsedOrRaw: ParsedBilingualQuery | string): CatalogSearchScore
export function rankCatalogItems<T>(items: readonly T[], query: unknown, options: RankCatalogItemsOptions<T>): Array<RankedCatalogEntry<T>>
export function buildFacetCounts<T>(
  items: readonly T[],
  extractors: Record<string, (item: T) => string | string[] | null | undefined>,
): Record<string, FacetCountEntry[]>

export declare const THUMB_WIDTH_BUCKETS: readonly number[]
export declare const THUMB_MIN_SOURCE_BYTES: number

export interface MediaThumbnailResult {
  absolutePath: string
  mime: string
  size: number
  mtimeMs: number
  etag: string
  cached: boolean
}

export interface MediaThumbnailCacheOptions {
  cacheDir?: string
  maxEntries?: number
  maxBytes?: number
  maxConcurrency?: number
  minSourceBytes?: number
  loadSharp?: () => unknown
  runSips?: (args: { sourcePath: string; outputPath: string; width: number }) => Promise<boolean>
  onWarn?: (message: string, err?: unknown) => void
}

export interface MediaThumbnailRequest {
  sourcePath: string
  mime: string
  size?: number
  mtimeMs?: number
  width: number
  signal?: AbortSignal
}

export interface MediaThumbnailCache {
  getThumbnail: (req: MediaThumbnailRequest) => Promise<MediaThumbnailResult | null>
}

export function parseThumbWidth(raw: unknown): number | null
export function isThumbnailableImageMime(mime: unknown): boolean
export function createMediaThumbnailCache(opts?: MediaThumbnailCacheOptions): MediaThumbnailCache
