import { spawnSync } from 'node:child_process'
import { resolve, sep } from 'node:path'

function isInside(parent, candidate) {
  const root = resolve(parent)
  const path = resolve(candidate)
  return path === root || path.startsWith(`${root}${sep}`)
}

function parseGitNames(output, { porcelain = false } = {}) {
  const records = String(output || '').includes('\0')
    ? String(output).split('\0').filter(Boolean)
    : String(output).split(/\r?\n/).filter(Boolean)
  const names = []
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (!porcelain) {
      names.push(record.trim())
      continue
    }
    // Porcelain v1 -z stores the two-column status followed by a path. Rename
    // and copy records carry the second path in the next NUL-delimited field.
    const status = record.slice(0, 2)
    const path = record.slice(3)
    if (path) names.push(path)
    if (/[RC]/.test(status) && records[index + 1]) names.push(records[++index])
  }
  return names
    .map(name => name.trim())
    .filter(Boolean)
}

/** Collect changed paths between `base...HEAD` plus working-tree edits using Node stdlib only. */
export function changedFilesFromGit(root, base = 'origin/main', { strict = false, includeRenameSources = false } = {}) {
  const changed = new Set()
  const diff = spawnSync('git', ['-C', root, 'diff', '--name-only', '-z', ...(includeRenameSources ? ['--no-renames'] : []), `${base}...HEAD`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (diff.status !== 0) {
    if (strict) throw new Error(`无法计算 ${base}...HEAD diff：${(diff.stderr || '').trim()}`)
  } else {
    for (const name of parseGitNames(diff.stdout)) changed.add(resolve(root, name))
  }
  const status = spawnSync('git', ['-C', root, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (status.status !== 0) {
    if (strict) throw new Error(`无法读取工作树状态：${(status.stderr || '').trim()}`)
  } else {
    for (const name of parseGitNames(status.stdout, { porcelain: true })) changed.add(resolve(root, name))
  }
  return [...changed].filter(file => isInside(root, file)).sort()
}
