import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { zh } from './i18n/zh-CN.js'

const CLIENT_DIR = dirname(fileURLToPath(import.meta.url))
const EXPORT_DIALOG_PATH = join(CLIENT_DIR, 'openreel', 'web', 'components', 'editor', 'ExportDialog.tsx')
const DEVICE_CAPS_PATH = join(CLIENT_DIR, 'openreel', 'core', 'device', 'device-capabilities.ts')
const PRESET_MANAGER_PATH = join(CLIENT_DIR, 'openreel', 'web', 'components', 'editor', 'ExportPresetManager.tsx')
const DSW_MAP_PATH = join(CLIENT_DIR, 'theme', 'dsw-map.css')

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

test('formatDeviceSummary joins CPU and GPU metadata with spaces instead of middle dots', () => {
  const src = readFileSync(DEVICE_CAPS_PATH, 'utf8')
  const match = /export function formatDeviceSummary[\s\S]*?return parts\.join\(([^)]+)\)/.exec(src)
  assert.ok(match, 'formatDeviceSummary must return parts.join(...)')
  assert.equal(match[1].trim(), '" "', 'formatDeviceSummary must not use middle dot or bullet separators')
})

test('ExportDialog defaults non-core disclosures to collapsed and removes middle dots and bullets', () => {
  const raw = readFileSync(EXPORT_DIALOG_PATH, 'utf8')
  const src = stripComments(raw)

  assert.match(src, /const \[showPresetManager, setShowPresetManager\] = useState\(false\)/)
  assert.match(src, /const \[showSavePreset, setShowSavePreset\] = useState\(false\)/)
  assert.match(src, /const \[showMoreOptions, setShowMoreOptions\] = useState\(false\)/)
  assert.match(src, /encoding:\s*false,\s*audio:\s*false,\s*captions:\s*false,\s*enhance:\s*false/)

  assert.equal(src.includes('·'), false, 'ExportDialog.tsx must not render middle dot separators')
  assert.equal(src.includes('•'), false, 'ExportDialog.tsx must not render bullet separators')
  assert.match(src, /data-testid="export-preset-manager-toggle"/)
  assert.match(src, /data-testid="export-more-options-toggle"/)
  assert.match(src, /data-testid="export-custom-toggle-encoding"/)
  assert.match(src, /data-testid="export-custom-toggle-audio"/)
  assert.match(src, /data-testid="export-custom-toggle-captions"/)
  assert.match(src, /data-testid="export-custom-toggle-enhance"/)
  assert.match(src, /className="clip-export-accordion-body" hidden=\{!openCustomSections\.encoding\}/)
  assert.match(src, /!\[[^\]]*"prores"[^\]]*\]\.includes\(customSettings\.codec\)/)
})

test('ExportPresetManager translates Delete button and dsw-map removes conflicting narrow platform width rule', () => {
  const pm = readFileSync(PRESET_MANAGER_PATH, 'utf8')
  assert.match(pm, /\{t\("Delete"\)\}/)
  assert.match(pm, /clip-export-preset-manager/)

  const dswMap = readFileSync(DSW_MAP_PATH, 'utf8')
  assert.equal(
    dswMap.includes('.clip-export-dialog:not(.mobile-export-advanced) .export-platforms'),
    false,
    'dsw-map.css must not override apple-hig.css horizontal platform strip width at narrow split panes',
  )
})

test('Chinese export dictionary fixes MT artifacts and keeps short labels clean', () => {
  assert.equal(zh['Square format for feed posts (60s max)'], '方形动态格式（最长 60 秒）')
  assert.equal(zh['Square format for feed posts (60s max)'].includes('种子标签'), false)
  assert.equal(zh['Container, codec, resolution, and frame rate'], '封装格式、编码器、分辨率与帧率')
  assert.equal(zh['Container, codec, resolution, and frame rate'].includes('集装箱'), false)
  assert.equal(zh['Images & GIF'], '静帧动图')
  assert.equal(zh['Images & GIF'].includes('&'), false)
  assert.equal(zh['Smaller File'], '压缩体积')
  assert.equal(zh['Nothing rendered yet'], '暂无缓存')
  assert.equal(zh['Rendered frames available'], '可复用')
  assert.equal(zh['HDR output unavailable.'], 'HDR 不可用。')
  assert.equal(zh['SDR, Rec.709'], 'SDR（Rec.709）')
  assert.equal(zh['SDR, Rec.2020'], 'SDR（Rec.2020）')
  assert.equal(zh['More options'], '更多选项')
  assert.equal(zh['Manage presets'], '管理预设')
  assert.equal(zh['Encoding & color'], '编码与色彩')
  assert.equal(zh['{0} kbps audio'], '{0} kbps 音频')
})
