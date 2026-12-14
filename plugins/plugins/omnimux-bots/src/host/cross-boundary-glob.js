import { readdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { expandHome, realBeyond } from './folders.js'
import { expandBraceAlternationsWithMeta } from './privacy.js'
import { BotError } from './state.js'
import {
  foldPath,
  globSegmentToRegex,
  hasBraceSpanWithPathOrDotDot,
  safeStatDir,
  staticPatternPrefix,
} from './cross-boundary-paths.js'

export function createGlobBoundaryChecker({
  privacy,
  warn,
  assertNoProtectedPath,
  assertNoProtectedText,
}) {
  async function readDirEntries(dir, memo) {
    if (!dir) return []
    const key = `dirents:${process.platform === 'linux' ? dir : dir.toLowerCase()}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      try {
        return await readdir(dir, { withFileTypes: true })
      } catch (err) {
        if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
          warn?.('omnimux-bots: readdir failed in glob guard', err)
        }
        return []
      }
    })()
    if (memo) {
      memo.set(key, promise)
      promise.catch(() => memo.delete(key))
    }
    return promise
  }

  async function readDirEntriesStrict(dir, memo) {
    if (!dir) return { entries: [], denied: false }
    const key = `dirents-strict:${foldPath(dir)}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      try {
        return { entries: await readdir(dir, { withFileTypes: true }), denied: false }
      } catch (err) {
        if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
          return { entries: [], denied: false }
        }
        warn?.('omnimux-bots: readdir failed in glob guard', err)
        return { entries: [], denied: true }
      }
    })()
    if (memo) {
      memo.set(key, promise)
      promise.then(undefined, () => {
        memo.delete(key)
      })
    }
    return promise
  }

  async function hasMatchingEntryInside(startDir, remainingSegments, { memo }) {
    if (!startDir || remainingSegments.length === 0) return true
    if (remainingSegments.some(s => s === '..')) return true
    const compiled = remainingSegments.map(seg => (
      seg === '**' || seg === '.' ? null : globSegmentToRegex(seg, { allowBraces: true })
    ))
    const maxDepth = 32
    const maxDirs = 1024
    const startReal = await realBeyond(startDir)
    const queue = [{ dir: startDir, realDir: startReal, remIdx: 0, depth: 0 }]
    const visited = new Set()
    let dirsVisited = 0

    while (queue.length > 0) {
      if (dirsVisited >= maxDirs) return true
      const { dir, realDir, remIdx, depth } = queue.shift()
      if (remIdx >= remainingSegments.length) return true
      const visitKey = `${foldPath(realDir)}::${remIdx}`
      if (visited.has(visitKey)) continue
      visited.add(visitKey)
      dirsVisited += 1

      const seg = remainingSegments[remIdx]
      if (seg === '.') {
        if (remIdx + 1 >= remainingSegments.length) return true
        queue.push({ dir, realDir, remIdx: remIdx + 1, depth })
        continue
      }
      if (seg === '**') {
        if (remIdx + 1 >= remainingSegments.length) return true
        queue.push({ dir, realDir, remIdx: remIdx + 1, depth })
        const { entries, denied } = await readDirEntriesStrict(dir, memo)
        if (denied) return true
        for (const entry of entries) {
          const fullPath = join(dir, entry.name)
          if (entry.isDirectory() || (entry.isSymbolicLink() && await safeStatDir(fullPath, warn))) {
            if (depth + 1 > maxDepth) return true
            const childReal = entry.isSymbolicLink() ? await realBeyond(fullPath) : join(realDir, entry.name)
            queue.push({ dir: fullPath, realDir: childReal, remIdx, depth: depth + 1 })
          }
        }
        continue
      }

      const segRegex = compiled[remIdx]
      const { entries, denied } = await readDirEntriesStrict(dir, memo)
      if (denied) return true
      for (const entry of entries) {
        const fullPath = join(dir, entry.name)
        const isDirLike = entry.isDirectory() || (entry.isSymbolicLink() && await safeStatDir(fullPath, warn))
        if (segRegex.test(entry.name)) {
          if (remIdx + 1 >= remainingSegments.length) return true
          if (isDirLike) {
            if (depth + 1 > maxDepth) return true
            const childReal = entry.isSymbolicLink() ? await realBeyond(fullPath) : join(realDir, entry.name)
            queue.push({ dir: fullPath, realDir: childReal, remIdx: remIdx + 1, depth: depth + 1 })
          }
        }
        if (remIdx === 0 && isDirLike) {
          if (depth + 1 > maxDepth) return true
          const childReal = entry.isSymbolicLink() ? await realBeyond(fullPath) : join(realDir, entry.name)
          queue.push({ dir: fullPath, realDir: childReal, remIdx: 0, depth: depth + 1 })
        }
      }
    }
    return false
  }

  async function checkGlobSegmentsSymlinks(startDir, segments, { resolvedSearchBase, self, memo }) {
    if (!startDir || segments.length === 0 || !privacy.hasOtherProtectedBots(self)) return
    const compiled = segments.map(seg => (
      seg === '**' || seg === '.' || seg === '..' ? null : globSegmentToRegex(seg, { allowBraces: true })
    ))
    const maxDepth = 64
    const maxDirs = 16384
    const startReal = await realBeyond(startDir)
    const queue = [{ dir: startDir, realDir: startReal, segIdx: 0, depth: 0 }]
    const visited = new Set()
    let dirsVisited = 0
    let truncated = false

    while (queue.length > 0) {
      if (dirsVisited >= maxDirs) {
        truncated = true
        break
      }
      const { dir, realDir, segIdx, depth } = queue.shift()
      if (segIdx >= segments.length) continue
      const visitKey = `${foldPath(realDir)}::${segIdx}`
      if (visited.has(visitKey)) continue
      visited.add(visitKey)
      dirsVisited += 1

      const seg = segments[segIdx]
      if (seg === '.') {
        queue.push({ dir, realDir, segIdx: segIdx + 1, depth })
        continue
      }
      if (seg === '..') {
        const upLexical = resolve(dir, '..')
        const upReal = resolve(realDir, '..')
        await assertNoProtectedPath(upLexical, { self, search: true, base: resolvedSearchBase, memo })
        if (foldPath(upReal) !== foldPath(upLexical)) {
          await assertNoProtectedPath(upReal, { self, search: true, base: resolvedSearchBase, memo })
        }
        if (segIdx + 1 < segments.length) {
          if (depth + 1 > maxDepth) {
            truncated = true
            break
          }
          const upLexicalReal = await realBeyond(upLexical)
          queue.push({ dir: upLexical, realDir: upLexicalReal, segIdx: segIdx + 1, depth: depth + 1 })
          if (foldPath(upReal) !== foldPath(upLexical)) {
            queue.push({ dir: upReal, realDir: upReal, segIdx: segIdx + 1, depth: depth + 1 })
          }
        }
        continue
      }
      if (seg === '**') {
        if (segIdx + 1 < segments.length) {
          queue.push({ dir, realDir, segIdx: segIdx + 1, depth })
        }
        const entries = await readDirEntries(dir, memo)
        for (const entry of entries) {
          const fullPath = join(dir, entry.name)
          if (entry.isSymbolicLink()) {
            const hit = await privacy.ownerOfPath(fullPath, {
              self,
              search: true,
              base: resolvedSearchBase,
              memo,
            })
            if (hit && hit.owner?.id !== self) {
              const remaining = segments.slice(segIdx + 1)
              if (remaining.length === 0 || remaining.every(s => s === '**')) {
                throw new BotError('forbidden', `Access to ${hit.matched ?? fullPath} is blocked by privacy isolation.`)
              }
              if (await hasMatchingEntryInside(fullPath, remaining, { memo })) {
                throw new BotError('forbidden', `Access to ${hit.matched ?? fullPath} is blocked by privacy isolation.`)
              }
            } else if (await safeStatDir(fullPath, warn)) {
              if (depth + 1 > maxDepth) {
                truncated = true
                break
              }
              const targetReal = await realBeyond(fullPath)
              queue.push({ dir: fullPath, realDir: targetReal, segIdx, depth: depth + 1 })
            }
          } else if (entry.isDirectory()) {
            if (depth + 1 > maxDepth) {
              truncated = true
              break
            }
            queue.push({
              dir: fullPath,
              realDir: join(realDir, entry.name),
              segIdx,
              depth: depth + 1,
            })
          }
        }
        if (truncated) break
        continue
      }

      const segRegex = compiled[segIdx]
      const entries = await readDirEntries(dir, memo)
      for (const entry of entries) {
        if (!segRegex.test(entry.name)) continue
        const fullPath = join(dir, entry.name)
        if (entry.isSymbolicLink()) {
          await assertNoProtectedPath(fullPath, {
            self,
            search: true,
            base: resolvedSearchBase,
            memo,
          })
          if (segIdx + 1 < segments.length && await safeStatDir(fullPath, warn)) {
            if (depth + 1 > maxDepth) {
              truncated = true
              break
            }
            const targetReal = await realBeyond(fullPath)
            queue.push({ dir: fullPath, realDir: targetReal, segIdx: segIdx + 1, depth: depth + 1 })
          }
        } else if (entry.isDirectory()) {
          await assertNoProtectedPath(fullPath, {
            self,
            search: true,
            base: resolvedSearchBase,
            memo,
          })
          if (segIdx + 1 < segments.length) {
            if (depth + 1 > maxDepth) {
              truncated = true
              break
            }
            queue.push({
              dir: fullPath,
              realDir: join(realDir, entry.name),
              segIdx: segIdx + 1,
              depth: depth + 1,
            })
          }
        }
      }
      if (truncated) break
    }

    if (truncated || (dirsVisited >= maxDirs && queue.length > 0)) {
      throw new BotError('forbidden', 'Glob traversal limit exceeded near protected scope.')
    }
  }

  async function checkGlobPattern(pat, searchBase, { self, memo }) {
    if (typeof pat !== 'string' || pat.trim() === '') return
    const resolvedSearchBase = searchBase ? resolve(searchBase) : resolve('.')
    const { branches, overflowed, hasRemaining } = expandBraceAlternationsWithMeta(pat, {
      requireComma: true,
      allowSequence: true,
      allowFallback: false,
    })
    if ((overflowed || hasRemaining) && hasBraceSpanWithPathOrDotDot(pat) && privacy.hasOtherProtectedBots(self)) {
      throw new BotError('forbidden', 'Overly complex brace pattern crossing paths near protected scope.')
    }
    const candidates = (overflowed || hasRemaining) ? [...new Set([...branches, pat])] : branches
    for (const branch of candidates) {
      const prefix = staticPatternPrefix(branch)
      if (prefix) {
        await assertNoProtectedPath(prefix, { self, search: true, base: resolvedSearchBase, memo })
      }
      const firstWildIdx = branch.search(/[*?[{]/)
      if (firstWildIdx !== -1) {
        const beforeWild = branch.slice(0, firstWildIdx)
        const lastSep = Math.max(beforeWild.lastIndexOf('/'), beforeWild.lastIndexOf('\\'))
        const segStart = lastSep + 1
        const restAfterStart = branch.slice(segStart)
        const nextSepRel = restAfterStart.search(/[\\/]/)
        const segEnd = nextSepRel === -1 ? branch.length : segStart + nextSepRel
        const parentPrefix = branch.slice(0, segStart)
        let parentDir = resolvedSearchBase
        if (parentPrefix) {
          const expandedPrefix = expandHome(parentPrefix)
          parentDir = isAbsolute(expandedPrefix)
            ? resolve(expandedPrefix)
            : resolve(resolvedSearchBase, expandedPrefix)
        }
        const wildSegments = restAfterStart.split(/[\\/]+/).filter(Boolean)
        await checkGlobSegmentsSymlinks(parentDir, wildSegments, { resolvedSearchBase, self, memo })

        const afterWildcard = branch.slice(segEnd + 1)
        const postWildDotDots = afterWildcard
          ? afterWildcard.split(/[\\/]+/).filter(s => s === '..').length
          : 0
        if (postWildDotDots > 0) {
          const hopBases = parentDir === resolvedSearchBase
            ? [resolvedSearchBase]
            : [parentDir, resolvedSearchBase]
          const maxHops = Math.min(postWildDotDots, 64)
          for (const startParent of hopBases) {
            let curParent = startParent
            for (let hop = 0; hop < maxHops; hop += 1) {
              const nextParent = resolve(curParent, '..')
              if (nextParent === curParent) break
              curParent = nextParent
              await assertNoProtectedPath(curParent, { self, search: true, base: resolvedSearchBase, memo })
            }
          }
        }
      }
      await assertNoProtectedText(branch, { self, base: resolvedSearchBase, memo })
    }
  }

  return {
    checkGlobSegmentsSymlinks,
    checkGlobPattern,
  }
}
