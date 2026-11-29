import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const bundlePath = join(packageRoot, 'lib', 'client.js')
const clipSlicePath = join(clientDir, 'openreel', 'web', 'stores', 'project', 'clip-slice.ts')
const contextMenuPath = join(clientDir, 'openreel', 'web', 'components', 'editor', 'timeline', 'ClipContextMenu.tsx')
const separateAudioPath = join(clientDir, 'openreel', 'web', 'services', 'separate-audio.ts')

const toUpperUnicodeEscape = (text) =>
  Array.from(text, (ch) => {
    const code = ch.charCodeAt(0)
    return code > 0x7f ? `\\u${code.toString(16).toUpperCase().padStart(4, '0')}` : ch
  }).join('')

test('E2E: built lib/client.js ships mediabunny stream-copy audio separation, download timeout guard, reactive lock state, and zh-CN copy', () => {
  assert.equal(existsSync(bundlePath), true, 'Built client bundle lib/client.js must exist before E2E check')
  const bundle = readFileSync(bundlePath, 'utf8')

  const asciiMarkers = [
    'FFmpeg download timed out after ',
    'Audio separation was cancelled.',
    'Audio separation is already in progress.',
    'clip-separate-audio',
    'separatingClipIds',
    'audio/x-m4a',
    'audio/mp4',
  ]
  for (const marker of asciiMarkers) {
    assert.notEqual(bundle.indexOf(marker), -1, `Expected compiled client bundle marker: ${marker}`)
  }

  const unicodeStrings = [
    'Separating audio…',
    '正在分离音频…',
    '正在分离音频，请稍候。',
    '该片段的音频已分离。',
    '请先解锁视频轨道，再分离音频。',
    '已取消音频分离。',
  ]
  for (const text of unicodeStrings) {
    assert.equal(text.includes('·'), false, `Middle dot forbidden in ${text}`)
    const escaped = toUpperUnicodeEscape(text)
    assert.equal(
      bundle.includes(text) || bundle.includes(escaped),
      true,
      `Expected compiled client bundle to include localized string ${text} (${escaped})`,
    )
  }

  // Verify the compiled client includes EncodedAudioPacketSource stream-copy and ClipContextMenu disabled binding
  assert.match(bundle, /EncodedAudioPacketSource/)
  assert.match(bundle, /"data-testid":"clip-separate-audio",disabled:editingDisabled\|\|isSeparatingAudio/)

  // Verify source contracts directly for background task registration and non-blocking import
  const clipSliceSource = readFileSync(clipSlicePath, 'utf8')
  assert.notEqual(clipSliceSource.indexOf('backgroundTasks.track('), -1)
  assert.notEqual(clipSliceSource.indexOf('separatingClipIds'), -1)
  assert.notEqual(clipSliceSource.indexOf('.replace(/\\.[^.]+$/, "")'), -1)

  const separateAudioSource = readFileSync(separateAudioPath, 'utf8')
  assert.notEqual(separateAudioSource.indexOf('extractAudioTrackStreamCopy('), -1)
  assert.notEqual(separateAudioSource.indexOf('probeAudioTracksFast('), -1)
  assert.notEqual(separateAudioSource.indexOf('importFile(file, false, false'), -1)

  const contextMenuSource = readFileSync(contextMenuPath, 'utf8')
  assert.notEqual(contextMenuSource.indexOf('data-testid="clip-separate-audio"'), -1)
  assert.notEqual(contextMenuSource.indexOf('disabled={editingDisabled || isSeparatingAudio}'), -1)
  assert.notEqual(contextMenuSource.indexOf('t("Separating audio…")'), -1)
})
