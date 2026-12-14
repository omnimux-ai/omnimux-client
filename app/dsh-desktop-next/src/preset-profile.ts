/** Preset package ownership helpers used when rebuilding managed desktop profiles. */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const OWNED_PACKAGES_FILENAME = 'owned-packages.json'

/**
 * Read owned package names from a preset directory's `owned-packages.json` manifest,
 * falling back to scanning `pluginsDir` when no manifest is present.
 */
export function readOwnedPackages(presetDir: string, pluginsDir: string = join(presetDir, 'plugins')): string[] {
  const listed = join(presetDir, OWNED_PACKAGES_FILENAME)
  if (existsSync(listed)) {
    const parsed = JSON.parse(readFileSync(listed, 'utf8')) as unknown
    if (!Array.isArray(parsed) || parsed.some(entry => typeof entry !== 'string' || entry === '')) {
      throw new Error(`desktop preset ${OWNED_PACKAGES_FILENAME} must be a JSON array of package names`)
    }
    return parsed
  }
  return listPackageNames(pluginsDir)
}

/**
 * Discover package names under a node_modules-like tree, including scoped packages.
 * @param root - directory that holds package folders.
 * @returns package names in directory order.
 */
export function listPackageNames(root: string): string[] {
  if (!existsSync(root)) return []
  const names: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === '.bin' || entry.name === '.pnpm') continue
    if (entry.name.startsWith('@')) {
      for (const child of readdirSync(join(root, entry.name), { withFileTypes: true })) {
        if (!child.isDirectory()) continue
        if (existsSync(join(root, entry.name, child.name, 'package.json'))) {
          names.push(`${entry.name}/${child.name}`)
        }
      }
      continue
    }
    if (existsSync(join(root, entry.name, 'package.json'))) names.push(entry.name)
  }
  return names
}
