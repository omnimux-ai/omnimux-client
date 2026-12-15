import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { catalogRoot } from '../expert/catalog.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function validatorPath(skill: string, file: string): string {
  return join(catalogRoot(), 'skills', skill, 'scripts', file)
}

function runCli(scriptPath: string, args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' })
}

test('validate_video_replication_plan accepts valid plan and blocks placeholders, B-roll lip-flap, drift, and forbidden claims', async () => {
  const script = validatorPath('replicate-viral-video', 'validate_video_replication_plan.mjs')
  const mod = await import(pathToFileURL(script).href) as {
    validateVideoReplicationPlan: (plan: unknown) => { ok: boolean; errors: Array<{ code: string }> }
  }

  const valid = {
    schemaVersion: 1,
    source: { referenceKind: 'local-video', durationSec: 12, aspectRatio: '9:16' },
    targetProduct: {
      name: 'Travel Bottle',
      confirmedFacts: ['500ml stainless steel'],
      forbiddenClaims: ['miracle cure', 'CompetitorBrand'],
    },
    shots: [
      { id: 'shot-1', startSec: 0, endSec: 4, route: 'talking-head', prompt: 'Presenter holds bottle in kitchen.', speechText: 'Here is why this bottle keeps water cold.' },
      { id: 'shot-2', startSec: 4, endSec: 8, route: 'b-roll', prompt: 'Close-up hand pouring ice water, no talking, mouth closed.', forbidMouthMovement: true },
      { id: 'shot-3', startSec: 8, endSec: 12, route: 'motion-code', prompt: 'Animated temperature comparison chart.' },
    ],
    qaCheckpointsSec: [1, 6, 11],
  }
  assert.equal(mod.validateVideoReplicationPlan(valid).ok, true)

  const broken = {
    schemaVersion: 1,
    source: { referenceKind: 'local-video', durationSec: 10, aspectRatio: '9:16' },
    targetProduct: { name: 'Travel Bottle', confirmedFacts: [], forbiddenClaims: ['CompetitorBrand'] },
    shots: [
      { id: 's1', startSec: 0, endSec: 5, route: 'b-roll', prompt: 'A model smiling with {{placeholder}} and CompetitorBrand bottle.', speechText: 'accidental speech' },
      { id: 's2', startSec: 4, endSec: 20, route: 'talking-head', prompt: 'Presenter speaks' },
    ],
    qaCheckpointsSec: [1],
  }
  const res = mod.validateVideoReplicationPlan(broken)
  assert.equal(res.ok, false)
  const codes = new Set(res.errors.map((e) => e.code))
  for (const expected of [
    'unresolved-placeholder',
    'broll-speech-conflict',
    'broll-missing-no-talk-guard',
    'forbidden-claim-leak',
    'overlapping-shot-timing',
    'talking-head-missing-speech',
    'duration-drift-exceeded',
    'insufficient-qa-checkpoints',
  ]) {
    assert.equal(codes.has(expected), true, `expected error code ${expected}, got ${[...codes].join(',')}`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'omx-vid-val-'))
  tempDirs.push(dir)
  const validPath = join(dir, 'plan.json')
  writeFileSync(validPath, JSON.stringify(valid), 'utf8')
  const cliOk = runCli(script, ['--plan', validPath])
  assert.equal(cliOk.status, 0, cliOk.stderr)
})

test('validate_carousel_plan enforces contiguous pages, separated roles, placeholders, and risky claims', async () => {
  const script = validatorPath('shoppable-carousel', 'validate_carousel_plan.mjs')
  const mod = await import(pathToFileURL(script).href) as {
    validateCarouselPlan: (plan: unknown) => { ok: boolean; errors: Array<{ code: string }> }
  }

  const valid = {
    product_type: 'insulated bottle',
    selected_playbook: 'scenario-solution',
    reason: 'Best illustrates temperature retention',
    target_market: 'US',
    language: 'en',
    generation_enabled: true,
    pages: [
      {
        page_number: 1,
        image_type: 'hand-held-outdoor',
        sales_role: 'hook',
        shot: 'medium close-up',
        subject_action: 'holding bottle beside iced coffee',
        scene: 'sunny desk',
        layout: 'top headline, centered bottle',
        copy: 'Cold all afternoon.',
        prompt: 'Photorealistic hand holding insulated bottle. Never include unseen gifts or 100% effective claim.',
        fidelity_requirements: ['matte sage green finish'],
        negative_requirements: ['no extra straw'],
      },
    ],
  }
  assert.equal(mod.validateCarouselPlan(valid).ok, true)

  const invalid = {
    product_type: 'bottle',
    selected_playbook: '',
    reason: '{{todo}}',
    target_market: 'US',
    language: 'en',
    generation_enabled: true,
    pages: [
      {
        page_number: 2,
        image_type: 'hook',
        sales_role: 'hook',
        shot: 'close-up',
        subject_action: 'resting',
        scene: 'studio',
        layout: 'center',
        copy: '最强第一效果 100% 有效',
        prompt: '',
        fidelity_requirements: [],
        negative_requirements: [],
      },
    ],
  }
  const res = mod.validateCarouselPlan(invalid)
  assert.equal(res.ok, false)
  const codes = new Set(res.errors.map((e) => e.code))
  for (const expected of [
    'missing-selected_playbook',
    'unresolved-placeholder',
    'non-contiguous-page-number',
    'conflated-image-type-sales-role',
    'risky-marketing-claim',
    'missing-generation-prompt',
    'missing-fidelity-requirements',
    'missing-negative-requirements',
  ]) {
    assert.equal(codes.has(expected), true, `expected ${expected}, got ${[...codes].join(',')}`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'omx-car-val-'))
  tempDirs.push(dir)
  const badPath = join(dir, 'bad.json')
  writeFileSync(badPath, JSON.stringify(invalid), 'utf8')
  const cliBad = runCli(script, [`--plan=${badPath}`])
  assert.equal(cliBad.status, 1)
})

test('validate_carousel_replication blocks missing-ref disguised replication and source brand leaks', async () => {
  const script = validatorPath('replicate-carousel', 'validate_carousel_replication.mjs')
  const mod = await import(pathToFileURL(script).href) as {
    validateCarouselReplication: (plan: unknown, ref?: unknown) => { ok: boolean; errors: Array<{ code: string }> }
  }

  const refManifest = {
    project: 'carousel-replication',
    pages: [{ page_number: 1, download_status: 'success', view_status: 'reviewed' }],
    missing_pages: [2],
  }
  const validPlan = {
    project: 'carousel-replication',
    source_brand_terms: ['OldBrand'],
    generation_enabled: true,
    product: { name: 'PureMug' },
    pages: [
      {
        page_number: 1,
        reference_page: 1,
        is_extension: false,
        image_type: 'product-close-up',
        sales_role: 'hook',
        on_image_text: { headline: 'Built for daily travel' },
        fidelity_requirements: ['ceramic white glaze'],
        prohibited_additions: ['no OldBrand logo'],
        prompt: 'Clean photo of PureMug on oak table. Do not copy OldBrand.',
      },
      {
        page_number: 2,
        reference_page: null,
        is_extension: true,
        image_type: 'spec-card',
        sales_role: 'proof',
        fidelity_requirements: ['350ml capacity marking'],
        prohibited_additions: ['no unseen lid'],
        prompt: 'Overhead flatlay of PureMug with lid beside it.',
      },
    ],
  }
  assert.equal(mod.validateCarouselReplication(validPlan, refManifest).ok, true)

  const disguisedPlan = {
    project: 'carousel-replication',
    source_brand_terms: ['OldBrand'],
    product: { name: 'PureMug' },
    pages: [
      {
        page_number: 1,
        reference_page: 2,
        is_extension: false,
        image_type: 'hook',
        sales_role: 'hook',
        fidelity_requirements: ['white'],
        prohibited_additions: ['none'],
        prompt: 'OldBrand style bottle {{var}}',
      },
    ],
  }
  const res = mod.validateCarouselReplication(disguisedPlan, refManifest)
  assert.equal(res.ok, false)
  const codes = new Set(res.errors.map((e) => e.code))
  for (const expected of ['missing-reference-disguised-as-replication', 'source-brand-leak', 'unresolved-placeholder']) {
    assert.equal(codes.has(expected), true, `expected ${expected}, got ${[...codes].join(',')}`)
  }

  const dir = mkdtempSync(join(tmpdir(), 'omx-rep-val-'))
  tempDirs.push(dir)
  const pFile = join(dir, 'plan.json')
  const rFile = join(dir, 'ref.json')
  writeFileSync(pFile, JSON.stringify(validPlan), 'utf8')
  writeFileSync(rFile, JSON.stringify(refManifest), 'utf8')
  const cliOk = runCli(script, ['--plan', pFile, '--reference-manifest', rFile])
  assert.equal(cliOk.status, 0, cliOk.stderr)
})
