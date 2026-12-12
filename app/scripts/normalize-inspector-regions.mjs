// Rolldown names virtual CSS regions with the absolute pnpm store path. Keep
// their upstream source names but remove checkout-specific prefixes before pack.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const prefix = '//#region \\0dsh-devtools:css:'

export function normalizeRegions(source) {
  return source.replace(/^\/\/#region \\0dsh-devtools:css:([^\r\n]+)$/gmu, (_, id) => {
    const path = id.replaceAll('\\', '/')
    const marker = 'chrome-devtools-frontend/front_end/'
    const index = path.lastIndexOf(marker)
    if (index < 0) throw new Error('Unknown Inspector CSS module path')
    return prefix + path.slice(index)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const chunks = resolve(import.meta.dirname, '../deepseek-harness/packages/experimental/inspector/lib/devtools/chunks')
  for (const name of readdirSync(chunks).filter(name => name.endsWith('.js'))) {
    const file = join(chunks, name)
    const source = readFileSync(file, 'utf8')
    const normalized = normalizeRegions(source)
    if (normalized !== source) writeFileSync(file, normalized)
  }
}
