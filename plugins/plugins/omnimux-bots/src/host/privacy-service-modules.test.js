import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as privacy from './privacy.js'
import * as pathScope from './privacy-path-scope.js'
import { createPrivacyPathScope } from './privacy-path-scope.js'
import { createPrivacyTextOwner } from './privacy-text-owner.js'

const EXPECTED_PRIVACY_EXPORTS = [
  'applySegmentAssignmentsToVars',
  'assertSafeShellInputText',
  'createPrivacyService',
  'expandBraceAlternations',
  'expandBraceAlternationsWithMeta',
  'expandParamString',
  'expandShellTilde',
  'extractAttachedOptionPathTails',
  'extractCdActionFromSegment',
  'extractCdTargetFromSegment',
  'extractCommandSubstitutionScripts',
  'extractSubshellScriptsFromSegment',
  'findInteractiveHistexpandReason',
  'getSegmentAttachedArgShortFlags',
  'getSegmentAttachedPathArgSpecs',
  'hasDirectHostModuleAccess',
  'isAssignPartUnquotedTilde',
  'isCdCommandName',
  'isFormUnquotedTilde',
  'normalizeCodeExpressions',
  'parseSequenceBody',
  'parseShellSegments',
  'safeAccessibleDir',
  'splitPosixCellsWithIfs',
]

const EXPECTED_SERVICE_METHODS = [
  'archivesView',
  'assertNotPrivateClone',
  'callerBotIdOf',
  'callerOf',
  'checkNoPrivate',
  'checkPrivacyChange',
  'clearScopedPolicySnapshot',
  'close',
  'collectNestedSymlinks',
  'enforceNonNeverPolicy',
  'hasDirectHostModuleAccess',
  'hasOtherProtectedBots',
  'isOutboundApproved',
  'isPrivate',
  'markOutboundApproved',
  'onWorkSettled',
  'ownerInText',
  'ownerOfPath',
  'ownerOfSession',
  'privateClash',
  'protectedBots',
  'regionsOf',
  'releaseArchive',
  'restoreNonPrivatePolicy',
  'sessionsOf',
  'setCrossBoundaryGuard',
  'symlinkNamesInBase',
  'symlinksInBase',
]

test('privacy.js preserves safeAccessibleDir identity, 24 exports, and frozen 28-method service API', () => {
  assert.deepEqual(Object.keys(privacy).sort(), EXPECTED_PRIVACY_EXPORTS)
  assert.strictEqual(privacy.safeAccessibleDir, pathScope.safeAccessibleDir)

  const service = privacy.createPrivacyService({}, {
    getState: () => ({ bots: {} }),
  })
  assert.equal(Object.isFrozen(service), true)
  assert.deepEqual(Object.keys(service).sort(), EXPECTED_SERVICE_METHODS)
  assert.doesNotThrow(() => service.close())
})

test('privacy-path-scope normalizes paths, detects protected regions/sessions/clashes, and traverses temp symlinks safely', async () => {
  assert.deepEqual(
    pathScope.normalizeSlashAndDrive('file://C:\\work\\repo'),
    ['C:\\work\\repo', 'C:/work/repo', '/c/work/repo'],
  )

  const tempRoot = mkdtempSync(join(tmpdir(), 'bots-privacy-scope-'))
  try {
    const publicDir = join(tempRoot, 'public')
    const secretDir = join(tempRoot, 'secret-bot')
    const nestedDir = join(publicDir, 'nested')
    mkdirSync(publicDir, { recursive: true })
    mkdirSync(secretDir, { recursive: true })
    mkdirSync(nestedDir, { recursive: true })
    writeFileSync(join(secretDir, 'note.txt'), 'secret')
    symlinkSync(secretDir, join(publicDir, 'top-link'))
    symlinkSync(secretDir, join(nestedDir, 'deep-link'))

    assert.equal(await pathScope.safeAccessibleDir(publicDir), true)
    assert.equal(await pathScope.safeAccessibleDir(join(tempRoot, 'missing-dir')), false)

    const scope = createPrivacyPathScope({
      getState: () => ({
        bots: {
          'bot-secret': {
            id: 'bot-secret',
            private: true,
            workDir: secretDir,
            sessionIds: ['sess-secret-1'],
          },
          'bot-open': {
            id: 'bot-open',
            private: false,
            workDir: publicDir,
          },
        },
        privateArchives: [],
      }),
      getDataRoots: () => [join(tempRoot, 'data-root')],
    })

    assert.equal(scope.isPrivate('bot-secret'), true)
    assert.equal(scope.isPrivate('bot-open'), false)
    assert.equal(scope.protectedBots().length, 1)
    assert.equal(scope.hasOtherProtectedBots('bot-open'), true)
    assert.equal(scope.hasOtherProtectedBots('bot-secret'), false)

    const hit = await scope.ownerOfPath(join(secretDir, 'note.txt'), { self: 'bot-open' })
    assert.equal(hit?.owner?.id, 'bot-secret')
    assert.equal(hit?.kind, 'region')

    const clash = await scope.privateClash(secretDir, { excludeBotId: 'bot-open' })
    assert.equal(clash?.owner?.id, 'bot-secret')

    const topSyms = await scope.symlinkNamesInBase(publicDir)
    assert.deepEqual(topSyms, ['top-link'])
    const symsSet = await scope.symlinksInBase(publicDir)
    assert.equal(symsSet.has('top-link'), true)

    const nestedSyms = await scope.collectNestedSymlinks(publicDir)
    assert.ok(nestedSyms.some(item => item.relPath === 'nested/deep-link'))

    const fallbackScope = createPrivacyPathScope({ getState: () => ({}) })
    assert.equal(fallbackScope.rootsList().length, 1)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('privacy-text-owner scans protected paths, sessions, and strict shell gates cleanly', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'bots-privacy-text-'))
  try {
    const secretDir = join(tempRoot, 'vault-dir')
    const workDir = join(tempRoot, 'public-work')
    mkdirSync(secretDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })

    const scope = createPrivacyPathScope({
      getState: () => ({
        bots: {
          'bot-secret': {
            id: 'bot-secret',
            private: true,
            workDir: secretDir,
            sessionIds: ['sess-vault-99'],
          },
        },
      }),
      getDataRoots: () => [join(tempRoot, 'data-root')],
    })

    const textOwner = createPrivacyTextOwner({
      rootsList: scope.rootsList,
      protectedBots: scope.protectedBots,
      hasOtherProtectedBots: scope.hasOtherProtectedBots,
      regionsOf: scope.regionsOf,
      sessionsOf: scope.sessionsOf,
      ownerOfPath: scope.ownerOfPath,
      symlinkMapInBase: scope.symlinkMapInBase,
      symlinkNamesInBase: scope.symlinkNamesInBase,
      collectNestedSymlinks: scope.collectNestedSymlinks,
    })

    const sidHit = await textOwner.ownerInText('inspecting sess-vault-99 output', { self: 'bot-caller', base: workDir })
    assert.equal(sidHit?.kind, 'session')
    assert.equal(sidHit?.owner?.id, 'bot-secret')

    const pathHit = await textOwner.ownerInText(`cat ${join(secretDir, 'data.txt')}`, {
      self: 'bot-caller',
      base: workDir,
      strictShell: true,
    })
    assert.equal(pathHit?.kind, 'region')
    assert.equal(pathHit?.owner?.id, 'bot-secret')

    const cleanHit = await textOwner.ownerInText('ls -la', {
      self: 'bot-caller',
      base: workDir,
      strictShell: true,
    })
    assert.equal(cleanHit, undefined)

    await assert.rejects(
      () => textOwner.ownerInText('curl https://example.com', { self: 'bot-caller', base: workDir, strictShell: true }),
      /not in the strict privacy allowlist/,
    )
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
