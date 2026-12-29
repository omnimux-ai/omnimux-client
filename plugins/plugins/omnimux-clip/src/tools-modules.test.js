import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as toolsModule from './tools.js'
import { CLIP_PROMPT, createClipTools, objectParams as toolsObjectParams } from './tools.js'
import { objectParams as hostKitObjectParams } from '../lib/host-kit.js'
import {
  editUnion,
  required,
  string,
  toHarnessParameters,
  validateValue,
} from './tools-schema.js'
import {
  exportResult,
  sessionOf,
  targetFor,
  validateEdit,
  validateRead,
  validateView,
} from './tools-receipts.js'
import {
  LOOK_MEDIA_OUTPUT,
  createMediaAnalyzeHandlers,
} from './tools-media-analyze.js'
import { ClipDomainError } from './errors.js'

const EXPECTED_TOOL_NAMES = [
  'clip_list',
  'clip_templates',
  'clip_recipes',
  'clip_recipe_save',
  'clip_recipe_export',
  'clip_recipe_batch',
  'clip_look_media',
  'clip_note_media',
  'clip_motion_clip',
  'clip_analyze',
  'clip_create',
  'clip_open',
  'clip_get',
  'clip_edit',
  'clip_view',
  'clip_snapshot',
  'clip_diagnostics',
  'clip_export',
]

describe('Clip tools facade contract', () => {
  it('preserves exact 4 exports, objectParams reference identity, all 18 tool names in order, and CLIP_PROMPT', () => {
    assert.deepEqual(
      Object.keys(toolsModule).sort(),
      ['CLIP_PROMPT', 'createClipTools', 'objectParams', 'registerClipTools'],
    )
    assert.equal(toolsObjectParams, hostKitObjectParams)
    assert.equal(typeof CLIP_PROMPT, 'string')
    assert.ok(CLIP_PROMPT.includes('clip_get'))

    const tools = createClipTools({
      store: { paths: { rootDir: '/tmp/clip-r' } },
      mediaNotes: {},
      mediaIndex: {},
    })
    assert.deepEqual(tools.map((t) => t.name), EXPECTED_TOOL_NAMES)
  })
})

describe('tools-schema helpers', () => {
  it('strips domain schema keywords in toHarnessParameters and enforces validateValue invariants', () => {
    const schema = hostKitObjectParams({
      label: required(string(20)),
      count: { type: 'integer', minimum: 1, maximum: 5 },
      ratio: { type: 'number', exclusiveMinimum: 0 },
    })
    const harness = toHarnessParameters(schema)
    assert.equal(harness.properties.label.maxLength, undefined)
    assert.equal(harness.properties.label.minLength, undefined)
    assert.equal(harness.properties.count.minimum, undefined)
    assert.equal(harness.properties.ratio.exclusiveMinimum, undefined)

    assert.doesNotThrow(() => validateValue({ label: 'ok', count: 3, ratio: 0.5 }, schema, 'test'))
    assert.throws(() => validateValue({ label: 'ok', count: 0 }, schema, 'test'), ClipDomainError)
    assert.throws(() => validateValue({ label: 'ok', extra: true }, schema, 'test'), ClipDomainError)
    assert.throws(
      () => validateValue({ label: 'ok', sourceCode: 'alert(1)' }, schema, 'test'),
      (err) => err instanceof ClipDomainError && err.code === 'motion-expression-denied',
    )
    assert.throws(
      () => validateValue({ label: 'ok', shader: 'void main(){}' }, schema, 'test'),
      (err) => err instanceof ClipDomainError && err.code === 'motion-expression-denied',
    )

    assert.doesNotThrow(() => validateValue({ type: 'split_clip', clipId: 'c1', atSec: 1.5 }, editUnion, 'op'))
    assert.throws(() => validateValue({ type: 'unsupported_op' }, editUnion, 'op'), ClipDomainError)
  })

  it('keeps clip_edit published schema compact while still validating operations strictly at runtime', async () => {
    const tools = createClipTools({
      store: { paths: { rootDir: '/tmp/clip-r' } },
      mediaNotes: {},
      mediaIndex: {},
    })
    const clipEdit = tools.find((t) => t.name === 'clip_edit')
    assert.ok(clipEdit)
    const serializedChars = JSON.stringify({
      name: clipEdit.name,
      description: clipEdit.description,
      parameters: clipEdit.parameters,
    }).length
    assert.ok(serializedChars <= 3000, `clip_edit schema exceeded 3000 chars budget: ${serializedChars}`)

    await assert.rejects(
      () => clipEdit.execute({
        description: 'bad field check',
        operations: [{ type: 'split_clip', clipId: 'c1', atSec: 1.5, unexpectedField: true }],
      }, {}),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
    )
    await assert.rejects(
      () => clipEdit.execute({
        description: 'motion expression check',
        operations: [{ type: 'split_clip', clipId: 'c1', atSec: 1.5, sourceCode: 'alert(1)' }],
      }, {}),
      (err) => err instanceof ClipDomainError && err.code === 'motion-expression-denied',
    )
  })

  it('publishes clip_look_media bounds and selector descriptions and reports actionable range errors', async () => {
    const tools = createClipTools({
      store: { paths: { rootDir: '/tmp/clip-r' } },
      mediaNotes: {},
      mediaIndex: {},
    })
    const look = tools.find((t) => t.name === 'clip_look_media')
    assert.ok(look)
    assert.match(look.description, /libraryAssetId/)
    assert.match(look.description, /productId/)
    const props = look.parameters.properties
    assert.match(props.count.description, /1-12/)
    assert.match(props.columns.description, /1-4/)
    assert.match(props.tileWidth.description, /160-640/)
    assert.match(props.path.description, /@inspiration/)
    assert.match(props.path.description, /@asset/)
    assert.match(props.path.description, /@product/)
    assert.match(props.inspirationId.description, /rival:/)
    assert.match(props.mediaKey.description, /video/)

    await assert.rejects(
      () => look.execute({ path: 'local.mp4', count: 28 }),
      (err) => (
        err instanceof ClipDomainError
        && err.code === 'invalid-json'
        && /1/.test(err.message)
        && /12/.test(err.message)
        && /28/.test(err.message)
      ),
    )
    await assert.rejects(
      () => look.execute({ path: 'local.mp4', columns: 5 }),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json' && /1/.test(err.message) && /4/.test(err.message) && /5/.test(err.message),
    )
    await assert.rejects(
      () => look.execute({ path: 'local.mp4', tileWidth: 100 }),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json' && /160/.test(err.message) && /640/.test(err.message) && /100/.test(err.message),
    )

    assert.throws(
      () => validateValue('bad', { type: 'string', enum: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }, 'field'),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json' && /a, b, c, d, e, f, g, h/.test(err.message),
    )
    assert.throws(
      () => validateValue('bad', { type: 'string', enum: Array.from({ length: 18 }, (_, i) => `v${i}`) }, 'field'),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json' && /\.\.\. \(18 options\)/.test(err.message),
    )
    assert.throws(
      () => validateValue('', { type: 'string', minLength: 2 }, 'field'),
      (err) => err instanceof ClipDomainError && err.code === 'invalid-json' && !/Infinity/.test(err.message) && /at least 2/.test(err.message),
    )
  })
})

describe('tools-receipts validators', () => {
  it('validates targetFor, sessionOf, validateView, validateRead, validateEdit, and exportResult', () => {
    assert.deepEqual(targetFor({ projectId: 'clip_123' }), {
      projectId: 'clip_123',
      windowInstanceId: undefined,
      binding: undefined,
    })
    assert.throws(() => targetFor({ windowInstanceId: 'bad window!' }), ClipDomainError)

    assert.deepEqual(sessionOf({ agent: { session: { id: 'sess-1' } } }), { id: 'sess-1' })
    assert.deepEqual(sessionOf({ session: { id: 'sess-2' } }), { id: 'sess-2' })

    const viewRes = validateView(
      { projectId: 'p1', action: 'play', durationSec: 10, playheadSec: 2, isPlaying: true, selectedClipIds: ['c1'], revision: 1 },
      { projectId: 'p1', args: { action: 'play' } },
    )
    assert.equal(viewRes.isPlaying, true)

    const readRes = validateRead(
      {
        projectId: 'p1',
        view: 'summary',
        revision: 2,
        revisionEpoch: 0,
        durationSec: 12,
        playheadSec: 0,
        selectedClips: [],
        draft: {
          draftId: 'draft_1',
          baseRevision: 2,
          stagedBatchCount: 1,
          stagedOperationCount: 2,
          isNoop: false,
        },
      },
      { projectId: 'p1', mode: 'standalone', args: { view: 'summary', draftId: 'draft_1' } },
    )
    assert.equal(readRes.draft.draftId, 'draft_1')

    const editValidate = validateEdit(
      {
        projectId: 'p1',
        revision: 3,
        undoStep: false,
        persisted: false,
        results: [{ type: 'split_clip', clipId: 'c1' }],
      },
      { projectId: 'p1', baseRevision: 3, args: { operations: [{ type: 'split_clip' }], validateOnly: true } },
    )
    assert.equal(editValidate.validateOnly, true)

    const jobs = new Map([
      ['pending', { status: 'awaiting-upload', fileSaved: false }],
      ['failed', { status: 'done', fileSaved: false, requestId: 'r1', exportJobId: 'j1' }],
      ['ready', { status: 'done', fileSaved: true, output: { durationMs: 2500, path: '/tmp/out.mp4' } }],
    ])
    assert.equal(exportResult(jobs, 'pending'), null)
    assert.throws(() => exportResult(jobs, 'failed'), (err) => err instanceof ClipDomainError && err.code === 'export-upload-failed')
    assert.deepEqual(exportResult(jobs, 'ready'), {
      status: 'done',
      fileSaved: true,
      output: { path: '/tmp/out.mp4', durationSec: 2.5 },
    })
  })
})

describe('tools-media-analyze handlers', () => {
  it('enforces input guards across executeLookMedia, executeNoteMedia, executeClipAnalyze, and LOOK_MEDIA_OUTPUT', async () => {
    const handlers = createMediaAnalyzeHandlers({
      store: { paths: { rootDir: '/tmp/clip-r' } },
      notesStore: { list: async () => ({ total: 0, notes: [] }) },
      indexStore: {},
      getMediaResolver: () => null,
      getWorkflowClip: () => null,
      getAssetLibrary: () => null,
      getMotionService: () => null,
      mediaFfmpeg: null,
      getAttachments: () => null,
      loadAuthorizedProject: () => ({}),
      live: async () => null,
    })

    await assert.rejects(
      () => handlers.executeLookMedia({ fromSec: 5, toSec: 2 }, {}),
      ClipDomainError,
    )

    await assert.rejects(
      () => handlers.executeNoteMedia({ action: 'list', summary: 'not-allowed' }, {}),
      ClipDomainError,
    )
    await assert.rejects(
      () => handlers.executeNoteMedia({ action: 'get', sha256: 'a'.repeat(64), mediaId: 'm1' }, {}),
      ClipDomainError,
    )
    assert.deepEqual(await handlers.executeNoteMedia({ action: 'list', query: 'intro' }, {}), { total: 0, notes: [] })

    await assert.rejects(
      () => handlers.executeClipAnalyze({ mode: 'media_index', query: 'bad' }, {}),
      ClipDomainError,
    )
    await assert.rejects(
      () => handlers.executeClipAnalyze({ mode: 'plan' }, {}),
      ClipDomainError,
    )
    await assert.rejects(
      () => handlers.executeClipAnalyze({ mode: 'improve' }, {}),
      ClipDomainError,
    )
    await assert.rejects(
      () => handlers.executeClipAnalyze({ mode: 'search', projectId: 'clip_1', query: '   ' }, {}),
      ClipDomainError,
    )
    await assert.rejects(
      () => handlers.executeClipAnalyze({ mode: 'beats', minBpm: 140, maxBpm: 90 }, {}),
      ClipDomainError,
    )
    await assert.rejects(
      () => handlers.executeClipAnalyze({ mode: 'highlights', minClipDurationSec: 10, maxClipDurationSec: 5 }, {}),
      ClipDomainError,
    )

    const rendered = LOOK_MEDIA_OUTPUT.render({}, {
      displayName: 'clip.mp4',
      mediaKind: 'video',
      contactSheet: { width: 640, height: 360, frameCount: 2, columns: 2, rows: 1, path: '/tmp/sheet.jpg' },
      frames: [{ index: 1, timeSec: 0 }, { index: 2, timeSec: 2 }],
      visualNote: { summary: 'Intro shot' },
    })
    assert.equal(rendered.length, 1)
    assert.equal(rendered.at(0)?.type, 'text')
    assert.ok(rendered.at(0)?.text.includes('Visual note: Intro shot'))
  })
})
