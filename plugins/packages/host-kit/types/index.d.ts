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
