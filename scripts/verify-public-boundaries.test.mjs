import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasOperatorHome, isOutsideLink, routeAuthErrors, verifyPublicBoundaries } from './verify-public-boundaries.mjs'

const sourcePath = 'plugins/plugins/example/src/http.ts'
const homePath = ['','Users','policy-check-owner','profile'].join('/')
const windowsPath = ['C:', 'Users', 'policy-check-owner', 'profile'].join('\\')

test('direct plugin registrations require an effective explicit auth value', () => {
  for (const descriptor of [
    "{ kind: 'prefix', handler() {} }",
    "{ handler() { const auth = 'required'; } }",
    "{ handler() {}, auth: 'required', ...override }",
    "{ auth: 'required', auth: undefined }",
    "{ auth: 'required', [attribute]: undefined }",
  ]) {
    const source = `ctx.webServer.register(${descriptor})`
    assert.match(routeAuthErrors(sourcePath, source)[0], /requires explicit auth/)
  }
  assert.deepEqual(routeAuthErrors(sourcePath, `
    ctx.webServer.register({ ...route, auth: 'required', handler() {} })
    ctx.webServer['register']({ ['auth']: 'anonymous' })
    webServer.register({ auth: (request: Request) => request.method === 'HEAD' ? 'anonymous' : 'deny' })
    unrelated.register({ handler() {} })
    // webServer.register({ missing: true })
  `), [])
  assert.match(routeAuthErrors(sourcePath, "ctx['webServer'].register({ handler() {} })")[0], /requires explicit auth/)
  assert.match(routeAuthErrors(sourcePath, 'ctx.webServer.register(preparedRoute)')[0], /requires explicit auth/)
})

test('browser route declarations and factory return objects retain explicit auth', () => {
  const sourcePath = 'plugins/plugins/omnimux-browser/src/index.ts'
  const source = `
    import { createBridgeStatusRoute, createPairingRoutes } from './pairing-routes.ts'
    export function activate(ctx: Context) {
      const route = { auth: 'anonymous', handler() {} }
      ctx.webServer.register(route)
      const status = createBridgeStatusRoute()
      ctx.webServer.register(status)
      for (const route of createPairingRoutes()) ctx.webServer.register(route)
    }
  `
  const factories = `
    export function createBridgeStatusRoute(): Route {
      return { auth: 'required', handler() {} }
    }
    export function createPairingRoutes(): Route[] {
      const page = { auth: 'required', handler() {} }
      const submit = { auth: 'anonymous', handler() {} }
      return [page, submit]
    }
  `
  assert.deepEqual(routeAuthErrors(sourcePath, source, factories), [])
  assert.equal(routeAuthErrors(sourcePath, source.replace("auth: 'anonymous',", ''), factories).length, 1)
  assert.equal(routeAuthErrors(sourcePath, source, factories.replaceAll("auth: 'required',", '')).length, 2)
  assert.equal(routeAuthErrors(sourcePath, source, factories.replace(
    "return { auth: 'required', handler() {} }",
    "if (disabled) return { handler() {} }; return { auth: 'required', handler() {} }",
  )).length, 1)
})

test('tracked path policy handles relative symlinks, workstation paths and public URLs', () => {
  assert.equal(isOutsideLink('app/CLAUDE.md', 'AGENTS.md'), false)
  assert.equal(isOutsideLink('app/docs/ref', '../../README.md'), false)
  assert.equal(isOutsideLink('app/CLAUDE.md', '../../other-repo/AGENTS.md'), true)
  assert.equal(isOutsideLink('app/CLAUDE.md', '..\\..\\external'), true)
  assert.equal(isOutsideLink('app/CLAUDE.md', homePath), true)
  assert.equal(isOutsideLink('app/CLAUDE.md', windowsPath), true)
  const repoLinks = new Map([['app/parent', '..'], ['app/alias', 'parent/README.md'], ['app/loop', 'loop']])
  assert.equal(isOutsideLink('app/CLAUDE.md', 'alias', repoLinks), false)
  assert.equal(isOutsideLink('app/CLAUDE.md', 'parent/../external', repoLinks), true)
  assert.equal(isOutsideLink('app/CLAUDE.md', 'loop', repoLinks), true)
  assert.equal(hasOperatorHome('config.js', `profile: "${homePath}"`), true)
  assert.equal(hasOperatorHome('config.js', JSON.stringify(windowsPath)), true)
  assert.equal(hasOperatorHome('note.md', `[profile](file://${homePath})`), true)
  assert.equal(hasOperatorHome('config.js', 'endpoint: "https://example.test/home/settings"'), false)
  assert.equal(hasOperatorHome('fixture.test.js', ['','home','example','fixture'].join('/')), false)
  assert.equal(hasOperatorHome('fixture.test.js', homePath), true)
})

test('index scan enforces all three boundaries and only reports repository locations', t => {
  const root = mkdtempSync(join(tmpdir(), 'public-boundaries-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = args => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  const write = (path, contents) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  git(['init', '--quiet'])
  write('README.md', 'public text\n')
  write('app/AGENTS.md', 'public instructions\n')
  symlinkSync('AGENTS.md', join(root, 'app/CLAUDE.md'))
  write(sourcePath, "webServer.register({ auth: 'required', handler() {} })\n")
  write('untracked-private-note.txt', homePath)
  git(['add', 'README.md', sourcePath, 'app'])
  assert.deepEqual(verifyPublicBoundaries(root), [])

  symlinkSync('../../external-file', join(root, 'app/external.md'))
  write(sourcePath, 'webServer.register({ handler() {} })\n')
  const docPath = 'doc\nname.md'
  write(docPath, `intro\nPath: ${homePath}\n`)
  git(['add', 'app/external.md', sourcePath, docPath])
  const errors = verifyPublicBoundaries(root)
  assert.equal(errors.length, 3)
  assert.ok(errors.some(error => error.includes('app/external.md') && error.includes('outside')))
  assert.ok(errors.some(error => error.includes(JSON.stringify(docPath)) && error.includes(':2:')))
  assert.ok(errors.some(error => error.includes(sourcePath) && error.includes('explicit auth')))
  assert.ok(errors.every(error => !error.includes(homePath) && !error.includes('../../external-file')))
})

test('blocks private ops refs, signing identities, Keychain services, bundled resellers, and supports --staged', t => {
  const root = mkdtempSync(join(tmpdir(), 'public-boundaries-extra-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = args => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  const write = (path, contents) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  git(['init', '--quiet'])
  write('README.md', `Ref: ${['omnimux', 'audit', 'fixture', 'infra'].join('-')}\n`)
  write('package.json', `Developer ID Application: Test Dev (${['XYZ', '9876543'].join('')})\n`)
  write('app/tests/sign.spec.ts', `Developer ID Application: Example (${['EXAMPLE', '123'].join('')})\n`)
  write('docs/kc.md', `service ${['omnimux', 'production', 'admin_password'].join('/')}\n`)
  const bundledPath = 'plugins/plugins/omnimux/src/catalog/cloud/bundled/pricing.json'
  write(bundledPath, `{"note": "via ${['api', 'mart'].join('')}", "route": "/v1/tasks/autodl"}\n`)
  write('plugins/plugins/omnimux/src/catalog/specs/video-models.yaml', 'endpoint: /v1/tasks/autodl\n')
  git(['add', 'README.md', 'package.json', 'app/tests/sign.spec.ts', 'docs/kc.md', bundledPath, 'plugins/plugins/omnimux/src/catalog/specs/video-models.yaml'])

  const errors = verifyPublicBoundaries(root)
  assert.equal(errors.length, 4)
  assert.ok(errors.some(e => e.includes('README.md')))
  assert.ok(errors.some(e => e.includes('package.json')))
  assert.ok(errors.some(e => e.includes('docs/kc.md')))
  assert.ok(errors.some(e => e.includes('pricing.json')))
  assert.ok(errors.every(e => !e.includes('video-models.yaml')))

  // --staged restricts to staged changes only
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init', '--quiet'])
  write('clean.txt', 'ok\n')
  git(['add', 'clean.txt'])
  assert.deepEqual(verifyPublicBoundaries(root, { staged: true }), [])
})

test('redacts restricted match text and a restricted filename from diagnostics', t => {
  const root = mkdtempSync(join(tmpdir(), 'public-boundaries-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = args => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  const sample = '30% approved ' + 'margin'
  const restrictedFile = `${sample}.md`
  const restrictedRoute = `plugins/plugins/example/src/${sample}.ts`
  const signedFile = `CSC_NAME='Sample Team (${['XYZ', '9876543'].join('')})'.md`
  const restrictedCatalog = 'plugins/plugins/omnimux/src/catalog/specs/渠' + '道 700123.yaml'
  const bundledPath = 'plugins/plugins/omnimux/src/catalog/cloud/bundled/pricing.json'
  git(['init', '--quiet'])
  writeFileSync(join(root, 'notice.md'), sample)
  writeFileSync(join(root, restrictedFile), sample)
  mkdirSync(dirname(join(root, restrictedRoute)), { recursive: true })
  writeFileSync(join(root, restrictedRoute), 'webServer.register({ handler() {} })')
  mkdirSync(dirname(join(root, restrictedCatalog)), { recursive: true })
  writeFileSync(join(root, restrictedCatalog), '{}')
  writeFileSync(join(root, signedFile), sample)
  mkdirSync(dirname(join(root, bundledPath)), { recursive: true })
  writeFileSync(join(root, bundledPath), '{"note":"渠' + '道 700123"}')
  git(['add', '--all'])
  const failures = verifyPublicBoundaries(root)
  const output = failures.join('\n')
  assert.ok(output.includes('"notice.md":1'))
  assert.ok(output.includes(bundledPath))
  assert.ok(output.includes('[restricted path]: webServer.register'))
  assert.equal(failures.filter(error => error.endsWith('(file name)')).length, 4)
  assert.equal(output.includes(sample), false)
  assert.equal(output.includes('700123'), false)
  assert.equal(output.includes(signedFile), false)
})
