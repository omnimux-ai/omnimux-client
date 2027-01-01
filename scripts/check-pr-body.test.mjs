import assert from 'node:assert/strict'
import test from 'node:test'
import { checkPrBodyPublicBoundary } from './check-pr-body.mjs'

test('allows clean PR body and synthetic placeholder paths', () => {
  const safePath = ['', 'Users', 'example', 'docs.md'].join('/')
  assert.deepEqual(
    checkPrBodyPublicBoundary(`Clean PR summary referencing ${safePath} and unit test counts.`),
    [],
  )
})

test('rejects private ops refs, real home paths, signing identities, Keychain services, resellers, and margin/cost terms', () => {
  const opsRef = ['omnimux', 'audit', 'fixture', 'infra'].join('-')
  const realHome = ['', 'Users', 'operator1', 'repo'].join('/')
  const signing = `Developer ID Application: Sample Dev (${['ABC', '1234567'].join('')})`
  const kc = ['omnimux', 'production', 'session_secret'].join('/')
  const reseller = ['api', 'mart'].join('')
  const margin = '30% approved ' + 'margin'
  const internalReport = ['.agent-reports', 'out.md'].join('/')

  assert.equal(checkPrBodyPublicBoundary(`Ref ${opsRef}`).length, 1)
  assert.equal(checkPrBodyPublicBoundary(`Ref ${opsRef}-temporary`).length, 1)
  assert.equal(checkPrBodyPublicBoundary(`Path ${realHome}`).length, 1)
  assert.equal(checkPrBodyPublicBoundary(`Cert ${signing}`).length, 1)
  assert.equal(checkPrBodyPublicBoundary(`Keychain ${kc}`).length, 1)
  assert.equal(checkPrBodyPublicBoundary(`Via ${reseller}`).length, 1)
  assert.equal(checkPrBodyPublicBoundary(margin).length, 1)
  assert.equal(checkPrBodyPublicBoundary(internalReport).length, 1)
})

test('rejects a restricted business term without returning its text', () => {
  const sample = '30% approved ' + 'margin'
  const failures = checkPrBodyPublicBoundary(sample)
  assert.equal(failures.length, 1)
  assert.equal(failures.join('\n').includes(sample), false)
})
