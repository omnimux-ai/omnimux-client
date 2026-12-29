import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { validateUploadPaths } from '../src/upload-security.ts'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa7, 0x35, 0x81,
  0x84, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])

describe('browser_upload managed-media allowlist', () => {
  it('allows allowlisted managed media under DSH_HOME while still blocking credentials, secrets, and symlink escapes', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'browser-upload-sec-')))
    try {
      const homeDir = join(root, 'home')
      const dshHome = join(homeDir, '.dsh')
      const prodMedia = join(dshHome, 'omnimux', 'products', 'media')
      const clipExports = join(dshHome, 'omnimux', 'clip', 'exports')
      mkdirSync(prodMedia, { recursive: true })
      mkdirSync(clipExports, { recursive: true })

      const allowedImg = join(prodMedia, 'hero.png')
      writeFileSync(allowedImg, PNG)
      const allowedExport = join(clipExports, 'final.mp4')
      writeFileSync(allowedExport, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]))

      const authFile = join(dshHome, 'auth.json')
      writeFileSync(authFile, '{"token":"secret"}')
      const viewerKey = join(dshHome, '.dsh-viewer-asset-key')
      writeFileSync(viewerKey, 'secret-hmac-key')
      const managedEnv = join(prodMedia, '.env')
      writeFileSync(managedEnv, 'API_KEY=secret')
      const managedKey = join(prodMedia, 'server.key')
      writeFileSync(managedKey, 'key-material')
      const managedEscape = join(prodMedia, 'escape.png')
      symlinkSync(authFile, managedEscape)

      const resolved = validateUploadPaths([allowedImg, allowedExport], { homeDir, dshHome })
      assert.deepEqual(resolved, [allowedImg, allowedExport])

      for (const blocked of [authFile, viewerKey, managedEnv, managedKey, managedEscape]) {
        assert.throws(() => validateUploadPaths([blocked], { homeDir, dshHome }), /blocked by upload security policy/)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('supports custom DSH_HOME outside $HOME for managed media while blocking sibling files', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'browser-upload-custom-dsh-')))
    try {
      const homeDir = join(root, 'home')
      const customDsh = join(root, 'custom-dsh-home')
      const assetDir = join(customDsh, 'omnimux', 'assets', 'data', 'files', 'ast_1')
      mkdirSync(homeDir, { recursive: true })
      mkdirSync(assetDir, { recursive: true })

      const okFile = join(assetDir, 'card.png')
      writeFileSync(okFile, PNG)
      const badFile = join(customDsh, 'credentials.json')
      writeFileSync(badFile, '{}')
      const badNonMedia = join(customDsh, 'omnimux', 'settings.json')
      mkdirSync(join(customDsh, 'omnimux'), { recursive: true })
      writeFileSync(badNonMedia, '{}')
      const badJsonInManaged = join(assetDir, 'index.json')
      writeFileSync(badJsonInManaged, '{}')
      const badHtmlInManaged = join(assetDir, 'evil.html')
      writeFileSync(badHtmlInManaged, '<script>alert(1)</script>')

      assert.deepEqual(validateUploadPaths([okFile], { homeDir, dshHome: customDsh }), [okFile])
      assert.throws(() => validateUploadPaths([badFile], { homeDir, dshHome: customDsh }), /blocked by upload security policy/)
      assert.throws(() => validateUploadPaths([badNonMedia], { homeDir, dshHome: customDsh }), /blocked by upload security policy/)
      assert.throws(() => validateUploadPaths([badJsonInManaged], { homeDir, dshHome: customDsh }), /blocked by upload security policy/)
      assert.throws(() => validateUploadPaths([badHtmlInManaged], { homeDir, dshHome: customDsh }), /blocked by upload security policy/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('marks tool:bridge-browser prompt provider as domain-gated to browser', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const indexSrc = readFileSync(join(here, '../src/index.ts'), 'utf8')
    assert.match(indexSrc, /Object\.defineProperty\(promptProvider,\s*'__omnimuxDomainGated',\s*\{\s*value:\s*'browser'\s*\}\)/)
    assert.match(indexSrc, /isDomainActive\(scope,\s*'browser'\)/)
  })
})
