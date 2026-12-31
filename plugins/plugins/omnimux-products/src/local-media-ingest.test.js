import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_ENTRIES,
  cleanupRemovedManagedMedia,
  copyProductMediaList,
  ingestLocalMediaEntry,
} from './local-media-ingest.js'

const WAV_BYTES = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00', 'latin1')
const ID3_BYTES = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00])
const MPEG_BYTES = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00])
const FLAC_BYTES = Buffer.from([0x66, 0x4c, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22])
const OGG_BYTES = Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00])
const M4A_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00])
const AIFF_BYTES = Buffer.from('FORM\x00\x00\x00\x24AIFFCOMM', 'latin1')
const WMA_BYTES = Buffer.from('3026b2758e66cf11a6d900aa0062ce6c00000000', 'hex')
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00])

let root
let mediaDir
let srcDir

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'products-ingest-')))
  mediaDir = join(root, 'media')
  srcDir = join(root, 'src')
  mkdirSync(mediaDir, { recursive: true })
  mkdirSync(srcDir, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('local-media-ingest multi-format & folder handling', () => {
  it('ingests supported audio, text, pdf, and docx files cleanly into mediaDir', async () => {
    const fixtures = [
      ['id3.mp3', ID3_BYTES, 'audio', 'audio/mpeg'],
      ['mpeg.mp3', MPEG_BYTES, 'audio', 'audio/mpeg'],
      ['clip.wav', WAV_BYTES, 'audio', 'audio/wav'],
      ['track.flac', FLAC_BYTES, 'audio', 'audio/flac'],
      ['voice.ogg', OGG_BYTES, 'audio', 'audio/ogg'],
      ['memo.m4a', M4A_BYTES, 'audio', 'audio/mp4'],
      ['raw.aiff', AIFF_BYTES, 'audio', 'audio/aiff'],
      ['legacy.wma', WMA_BYTES, 'audio', 'audio/x-ms-wma'],
      ['notes.md', Buffer.from('# 产品卖点\n清爽不粘腻'), 'text', 'text/markdown'],
      ['copy.txt', Buffer.from('plain text copy'), 'text', 'text/plain'],
      ['data.json', Buffer.from('{"ok":true}'), 'text', 'text/plain'],
      ['table.csv', Buffer.from('a,b\n1,2\n'), 'text', 'text/plain'],
      ['brief.pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), 'document', 'application/pdf'],
      ['spec.docx', Buffer.from('PK\x03\x04docx-bytes', 'latin1'), 'other', 'application/octet-stream'],
    ]
    for (const [name, buf, expectedKind, expectedMime] of fixtures) {
      const p = join(srcDir, name)
      writeFileSync(p, buf)
      const out = await ingestLocalMediaEntry(p, { mediaDir, trustedRoot: root })
      assert.equal(out.kind, expectedKind, name)
      assert.equal(out.mime, expectedMime, name)
      assert.equal(out.is_dir, false, name)
      assert.equal(existsSync(out.real_path), true, name)
      assert.equal(existsSync(p), true, name)
    }
  })

  it('ingests a nested folder, rolls back completely on invalid child, and removes managed dir on cleanup', async () => {
    const goodFolder = join(srcDir, 'campaign-pack')
    mkdirSync(join(goodFolder, 'sub'), { recursive: true })
    writeFileSync(join(goodFolder, 'cover.png'), PNG_BYTES)
    writeFileSync(join(goodFolder, 'sub', 'script.md'), '# script')
    const stagedDir = await ingestLocalMediaEntry(goodFolder, { mediaDir, trustedRoot: root })
    assert.equal(stagedDir.kind, 'directory')
    assert.equal(stagedDir.is_dir, true)
    assert.equal(stagedDir.entries_count, 3)
    assert.equal(existsSync(join(stagedDir.real_path, 'sub', 'script.md')), true)

    const removed = await cleanupRemovedManagedMedia([stagedDir], { mediaDir, trustedRoot: root })
    assert.equal(removed, 1)
    assert.equal(existsSync(stagedDir.real_path), false)
    assert.equal(existsSync(goodFolder), true)

    const beforeCount = readdirSync(mediaDir).length
    const badFolder = join(srcDir, 'bad-pack')
    mkdirSync(badFolder, { recursive: true })
    writeFileSync(join(badFolder, 'a-ok.png'), PNG_BYTES)
    writeFileSync(join(badFolder, 'z-evil.svg'), '<svg><script>alert(1)</script></svg>')
    await assert.rejects(
      () => ingestLocalMediaEntry(badFolder, { mediaDir, trustedRoot: root }),
      (err) => err.code === 'unsupported-media-type',
    )
    assert.equal(readdirSync(mediaDir).length, beforeCount)
  })

  it('rejects symlinks, sensitive credential paths, active payloads, weak audio prefixes, binary text, fake pdf, and depth/entry limits', async () => {
    const realPng = join(srcDir, 'real.png')
    writeFileSync(realPng, PNG_BYTES)

    // Root symlink and nested symlink
    const symRoot = join(srcDir, 'sym-root.png')
    symlinkSync(realPng, symRoot)
    await assert.rejects(() => ingestLocalMediaEntry(symRoot, { mediaDir, trustedRoot: root }), (err) => err.code === 'media-path-invalid')

    const symFolder = join(srcDir, 'sym-dir')
    mkdirSync(symFolder, { recursive: true })
    symlinkSync(realPng, join(symFolder, 'link.png'))
    await assert.rejects(() => ingestLocalMediaEntry(symFolder, { mediaDir, trustedRoot: root }), (err) => err.code === 'media-path-invalid')

    // Sensitive paths
    const envFile = join(srcDir, '.env')
    writeFileSync(envFile, 'SECRET=1')
    await assert.rejects(() => ingestLocalMediaEntry(envFile, { mediaDir, trustedRoot: root }), (err) => err.code === 'path-denied')

    const sshDir = join(srcDir, '.ssh')
    mkdirSync(sshDir, { recursive: true })
    const rsa = join(sshDir, 'id_rsa')
    writeFileSync(rsa, 'private')
    await assert.rejects(() => ingestLocalMediaEntry(rsa, { mediaDir, trustedRoot: root }), (err) => err.code === 'path-denied')

    const keyFile = join(srcDir, 'secret.key')
    writeFileSync(keyFile, 'private')
    await assert.rejects(() => ingestLocalMediaEntry(keyFile, { mediaDir, trustedRoot: root }), (err) => err.code === 'path-denied')

    // Active payloads & weak prefixes & invalid files
    const utf16LeSvg = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<svg></svg>', 'utf16le')])
    const utf16BeSvg = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('<svg></svg>', 'utf16le').swap16()])
    const oddUtf16Be = Buffer.from([0xfe, 0xff, 0x00, 0x3c, 0x00])
    const badFiles = [
      ['evil.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
      ['evil.html', Buffer.from('<!doctype html><script>alert(1)</script>')],
      ['bom-le.txt', utf16LeSvg],
      ['bom-be.png', utf16BeSvg],
      ['bom-be-odd.txt', oddUtf16Be],
      ['weak.mp3', Buffer.from('ID3<script>alert(1)</script>')],
      ['weak.flac', Buffer.from('fLaC<script>alert(1)</script>')],
      ['weak.ogg', Buffer.from('OggS<script>alert(1)</script>')],
      ['nul.txt', Buffer.from([0x61, 0x00, 0x62])],
      ['fake.pdf', Buffer.from('not a pdf header')],
    ]
    for (const [name, buf] of badFiles) {
      const p = join(srcDir, name)
      writeFileSync(p, buf)
      await assert.rejects(
        () => ingestLocalMediaEntry(p, { mediaDir, trustedRoot: root }),
        (err) => err.code === 'unsupported-media-type',
        name,
      )
    }

    // Folder depth limit
    let deepDir = join(srcDir, 'deep')
    for (let i = 0; i <= MAX_FOLDER_DEPTH + 1; i += 1) {
      deepDir = join(deepDir, `d${i}`)
    }
    mkdirSync(deepDir, { recursive: true })
    await assert.rejects(
      () => ingestLocalMediaEntry(join(srcDir, 'deep'), { mediaDir, trustedRoot: root }),
      (err) => err.code === 'folder-too-large',
    )

    // Folder entry limit
    const hugeDir = join(srcDir, 'huge')
    mkdirSync(hugeDir, { recursive: true })
    for (let i = 0; i <= MAX_FOLDER_ENTRIES; i += 1) {
      writeFileSync(join(hugeDir, `f${i}.txt`), 'x')
    }
    await assert.rejects(
      () => ingestLocalMediaEntry(hugeDir, { mediaDir, trustedRoot: root }),
      (err) => err.code === 'folder-too-large',
    )
  })

  it('passes asset-ref items through copyProductMediaList untouched and skips them in cleanup', async () => {
    const refItem = {
      id: 'med_ref12345',
      source: 'asset-ref',
      asset_ref: { asset_id: 'ast_1', file_id: 'fil_1' },
      original_name: 'linxiao.png',
    }
    const copied = await copyProductMediaList([refItem], { mediaDir, trustedRoot: root })
    assert.deepEqual(copied, [refItem])
    assert.equal(readdirSync(mediaDir).length, 0)
    const removed = await cleanupRemovedManagedMedia([refItem], { mediaDir, trustedRoot: root })
    assert.equal(removed, 0)
  })
})
