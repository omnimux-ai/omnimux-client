import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertReferenceMediaType } from '../reference-storage/media-type.js'
import { mediaFromAudioMagic, probeTextAudio } from './audio.js'

const WAV_BYTES = Buffer.from('524946462400000057415645666d7420', 'hex')
const ID3_BYTES = Buffer.from('49443303000000000000', 'hex')
const WEBM_BYTES = Buffer.from('1a45dfa39f4286810142f7810142f281', 'hex')
const M4A_MAJOR_BYTES = Buffer.from(
  '0000001c667479704d344120000002004d34412069736f6d69736f32',
  'hex',
)
const M4A_COMPAT_BYTES = Buffer.from(
  '0000001c6674797069736f6d0000020069736f6d4d3441206d703432',
  'hex',
)
const M4B_MAJOR_BYTES = Buffer.from(
  '00000018667479704d344220000000004d34422069736f6d',
  'hex',
)
const VIDEO_MP4_BYTES = Buffer.from(
  '0000001c6674797069736f6d0000020069736f6d69736f326d703431',
  'hex',
)

test('mediaFromAudioMagic detects WAV, MP3, WebM, M4A/M4B while rejecting generic video MP4', () => {
  assert.equal(mediaFromAudioMagic(WAV_BYTES), 'audio/wav')
  assert.equal(mediaFromAudioMagic(ID3_BYTES), 'audio/mp3')
  assert.equal(mediaFromAudioMagic(WEBM_BYTES), 'audio/webm')
  assert.equal(mediaFromAudioMagic(M4A_MAJOR_BYTES), 'audio/m4a')
  assert.equal(mediaFromAudioMagic(M4A_COMPAT_BYTES), 'audio/m4a')
  assert.equal(mediaFromAudioMagic(M4B_MAJOR_BYTES), 'audio/m4a')
  assert.equal(mediaFromAudioMagic(VIDEO_MP4_BYTES), undefined)
  // Sliced Buffer with non-zero byteOffset must read the declared box size correctly.
  const padded = Buffer.concat([Buffer.alloc(7, 0xff), M4A_COMPAT_BYTES])
  assert.equal(mediaFromAudioMagic(padded.subarray(7)), 'audio/m4a')
  // Malformed ftyp declared box sizes (< 12, including 0 and 1 largesize) must not scan past the box boundary.
  assert.equal(mediaFromAudioMagic(Buffer.from('0000000b6674797069736f6d000002004d344120', 'hex')), undefined)
  assert.equal(mediaFromAudioMagic(Buffer.from('000000016674797000000000000000204d344120', 'hex')), undefined)
  assert.equal(mediaFromAudioMagic(Buffer.from('000000006674797069736f6d000002004d344120', 'hex')), undefined)
})

test('probeTextAudio accepts local M4A/WebM/WAV/MP3 and rejects generic MP4 with updated message', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-text-audio-'))
  try {
    const m4aPath = join(dir, 'sample.m4a')
    const webmPath = join(dir, 'sample.webm')
    const wavPath = join(dir, 'sample.wav')
    const mp3Path = join(dir, 'sample.mp3')
    const mp4Path = join(dir, 'video.mp4')
    await Promise.all([
      writeFile(m4aPath, M4A_MAJOR_BYTES),
      writeFile(webmPath, WEBM_BYTES),
      writeFile(wavPath, WAV_BYTES),
      writeFile(mp3Path, ID3_BYTES),
      writeFile(mp4Path, VIDEO_MP4_BYTES),
    ])
    assert.equal((await probeTextAudio(m4aPath)).mediaType, 'audio/m4a')
    assert.equal((await probeTextAudio(webmPath)).mediaType, 'audio/webm')
    assert.equal((await probeTextAudio(wavPath)).mediaType, 'audio/wav')
    assert.equal((await probeTextAudio(mp3Path)).mediaType, 'audio/mp3')
    await assert.rejects(
      () => probeTextAudio(mp4Path),
      /audio must be MP3, WAV, M4A, WebM, or MPEG/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('assertReferenceMediaType preserves audio/mp4 compatibility for M4A bytes', () => {
  assert.equal(assertReferenceMediaType(M4A_MAJOR_BYTES, 'audio/m4a'), 'audio/m4a')
  assert.equal(assertReferenceMediaType(M4A_MAJOR_BYTES, 'audio/mp4'), 'audio/mp4')
  assert.throws(() => assertReferenceMediaType(VIDEO_MP4_BYTES, 'audio/m4a'))
})
