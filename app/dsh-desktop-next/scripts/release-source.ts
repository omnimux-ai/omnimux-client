/** Shared source-branch and clean-sync verification for desktop releases. */

import { spawnSync } from 'node:child_process'

/** Strict SemVer release branch pattern: `release/vX.Y.Z` or `release/vX.Y.Z-prerelease`. */
export const RELEASE_BRANCH_RE = /^release\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u

/** Quiet git invocation; returns trimmed stdout or null on failure. */
function git(cwd: string, ...args: string[]): string | null {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0 || result.error) return null
  const out = result.stdout.trim()
  return out.length > 0 ? out : null
}

/** Tracked-file working tree status; empty string is clean, null is unreadable. */
function gitStatus(cwd: string): string | null {
  const result = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd, encoding: 'utf8' })
  if (result.status !== 0 || result.error) return null
  return result.stdout.trim()
}

export interface ReleaseTargetOptions {
  /** Repository root containing `.git`. */
  readonly repoRoot: string
  /** Package version from `dsh-desktop-next/package.json` when available. */
  readonly expectedVersion?: string
  /** Environment override (`DSH_RELEASE_BRANCH`) for detached build worktrees. */
  readonly env?: NodeJS.ProcessEnv
}

export interface AllowedReleaseTarget {
  readonly branch: string
  readonly remoteRef: string
  readonly fetchRef: string
  readonly releaseVersion: string | null
}

export interface ReleaseSourceCheckOptions extends ReleaseTargetOptions {
  /** Explicit expected commit SHA; defaults to local `HEAD`. */
  readonly expectedCommit?: string
  /** Fetch `origin <branch>` before comparing SHAs. */
  readonly fetchRemote?: boolean
  /** Error prefix describing the caller. */
  readonly label?: string
}

export interface VerifiedReleaseSource extends AllowedReleaseTarget {
  readonly commit: string
}

/**
 * Resolve the target branch allowed for a formal release build.
 * Accepts `main` or `release/v<semver>` (with matching package version when provided).
 */
export function resolveAllowedReleaseTarget(options: ReleaseTargetOptions): AllowedReleaseTarget {
  const explicit = options.env?.DSH_RELEASE_BRANCH?.trim()
  const branch = explicit && explicit.length > 0
    ? explicit
    : (git(options.repoRoot, 'symbolic-ref', '--quiet', '--short', 'HEAD') ?? 'main')

  if (branch === 'main') {
    return { branch: 'main', remoteRef: 'origin/main', fetchRef: 'main', releaseVersion: null }
  }
  const match = RELEASE_BRANCH_RE.exec(branch)
  if (!match) {
    throw new Error(`release source check: branch ${branch} is not allowed (must be main or release/v<version>)`)
  }
  const releaseVersion = match[1] ?? null
  if (releaseVersion === null) {
    throw new Error(`release source check: branch ${branch} is missing a SemVer version`)
  }
  if (!options.expectedVersion) {
    throw new Error(`release source check: branch ${branch} requires a readable package version to verify against`)
  }
  if (releaseVersion !== options.expectedVersion) {
    throw new Error(`release source check: branch ${branch} does not match package version ${options.expectedVersion}`)
  }
  return { branch, remoteRef: `origin/${branch}`, fetchRef: branch, releaseVersion }
}

/**
 * Verify a checkout is clean and exactly matches an allowed remote release branch.
 */
export function assertAllowedReleaseSource(options: ReleaseSourceCheckOptions): VerifiedReleaseSource {
  const label = options.label ?? 'release source check'
  const target = resolveAllowedReleaseTarget(options)
  if (options.fetchRemote === true) {
    const fetched = spawnSync('git', ['fetch', 'origin', target.fetchRef, '--quiet'], {
      cwd: options.repoRoot,
      encoding: 'utf8',
    })
    if (fetched.error !== undefined || fetched.status !== 0) {
      throw new Error(`${label}: cannot refresh ${target.remoteRef}; release builds require network access`)
    }
  }
  const commit = options.expectedCommit ?? git(options.repoRoot, 'rev-parse', 'HEAD')
  const remoteHead = git(options.repoRoot, 'rev-parse', target.remoteRef)
  if (commit === null) throw new Error(`${label}: cannot resolve git HEAD`)
  if (remoteHead === null) throw new Error(`${label}: cannot resolve ${target.remoteRef}`)
  if (commit !== remoteHead) {
    throw new Error(`${label}: HEAD ${commit} is not ${target.remoteRef} ${remoteHead}`)
  }
  const status = gitStatus(options.repoRoot)
  if (status === null) throw new Error(`${label}: cannot inspect git status`)
  if (status.length > 0) {
    throw new Error(`${label}: tracked worktree is dirty:\n${status}`)
  }
  return { ...target, commit }
}
