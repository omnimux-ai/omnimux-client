import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { zh, en } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const modalJsx = readFileSync(join(here, 'AssetPreviewModal.jsx'), 'utf8')
const stylesJs = readFileSync(join(here, 'styles.js'), 'utf8')

describe('AssetPreviewModal component contract and tokens compliance', () => {
  it('conforms to Backdrop, Container, Header, Body and Footer layout', () => {
    // Backdrop with Gaussian blur mask
    assert.match(modalJsx, /className="omnimux-assets-modal-backdrop"/)
    assert.match(modalJsx, /role="dialog"/)
    assert.match(modalJsx, /aria-modal="true"/)
    assert.match(modalJsx, /onClick=\{onClose\}/)

    // Wrapper and External Close Button
    assert.match(modalJsx, /className="omnimux-assets-modal-wrapper"/)
    assert.match(modalJsx, /className="omnimux-modal-close-btn is-external omnimux-assets-modal-close-external"/)
    assert.match(modalJsx, /strokeWidth="2.2"/)

    // Container with stopPropagation
    assert.match(modalJsx, /className="omnimux-assets-modal-container"/)

    // Header with title and extension badge; old CloseIcon removed from header
    assert.match(modalJsx, /className="omnimux-assets-modal-header"/)
    assert.match(modalJsx, /className="omnimux-assets-modal-badge"/)
    assert.doesNotMatch(modalJsx, /<CloseIcon\s+size=\{16\}\s*\/>/)

    // Body with media switch
    assert.match(modalJsx, /className="omnimux-assets-modal-body"/)
    assert.match(modalJsx, /className="omnimux-assets-modal-image"/)
    assert.match(modalJsx, /className="omnimux-assets-modal-video"/)
    assert.match(modalJsx, /className="omnimux-assets-modal-unsupported"/)

    // Footer with path and primary AddToConversation button
    assert.match(modalJsx, /className="omnimux-assets-modal-footer"/)
    assert.match(modalJsx, /className="omnimux-assets-modal-path"/)
    assert.match(modalJsx, /\{added \? t\('modal\.addedToConversation'\) : t\('modal\.addToConversation'\)\}/)
  })

  it('implements Escape key global listener for fast dismissal', () => {
    assert.match(modalJsx, /event\.key === 'Escape'/)
    assert.match(modalJsx, /window\.addEventListener\('keydown', handleKeyDown\)/)
    assert.match(modalJsx, /window\.removeEventListener\('keydown', handleKeyDown\)/)
  })

  it('implements 1800ms timer feedback on AddToConversation click', () => {
    assert.match(modalJsx, /setTimeout\([\s\S]*?, 1800\)/)
    assert.match(modalJsx, /disabled=\{added\}/)
    assert.match(modalJsx, /addMediaToConversation\(item\)/)
  })

  it('strictly adheres to 100% --dsw-* design tokens in styles.js for modal classes', () => {
    // Backdrop blur and mask
    assert.match(stylesJs, /\.omnimux-assets-modal-backdrop\s*\{[\s\S]*?backdrop-filter:\s*blur\(16px\);/)
    assert.match(stylesJs, /\.omnimux-assets-modal-backdrop\s*\{[\s\S]*?background:\s*var\(--dsw-alias-bg-mask-1\);/)

    // Container tokens
    assert.match(stylesJs, /\.omnimux-assets-modal-container\s*\{[\s\S]*?background:\s*var\(--dsw-alias-bg-base/)
    assert.match(stylesJs, /\.omnimux-assets-modal-container\s*\{[\s\S]*?border:\s*1px\s+solid\s+var\(--dsw-alias-border-l2\);/)
    assert.match(stylesJs, /\.omnimux-assets-modal-container\s*\{[\s\S]*?box-shadow:\s*0\s+16px\s+48px\s+var\(--dsw-alias-bg-mask-1\);/)

    // Image contain style
    assert.match(stylesJs, /\.omnimux-assets-modal-image\s*\{[\s\S]*?object-fit:\s*contain;/)

    // No bare rgba or hex anywhere in the modal section. The slice stops at the
    // next section banner: the cloud card rules below it deliberately paint the
    // audio plate in fixed dark media colours, which is a different surface from
    // the modal chrome this assertion is about.
    const modalStart = stylesJs.indexOf('.omnimux-assets-modal-backdrop')
    const cloudSection = stylesJs.indexOf('/* ---- cloud assets', modalStart)
    const modalCssPart = stylesJs.slice(modalStart, cloudSection === -1 ? undefined : cloudSection)
    assert.doesNotMatch(modalCssPart, /#[0-9a-fA-F]{3,8}\b/)
    assert.doesNotMatch(modalCssPart, /rgba\(/)
  })

  it('contains valid modal localization in zh and en', () => {
    assert.equal(zh['modal.addToConversation'], '加入对话')
    assert.equal(zh['modal.addedToConversation'], '已加入')
    assert.equal(zh['modal.close'], '关闭预览')
    assert.equal(zh['modal.unsupportedMedia'], '当前文件格式不支持内嵌预览')

    assert.equal(en['modal.addToConversation'], 'Add to Chat')
    assert.equal(en['modal.addedToConversation'], 'Added')
    assert.equal(en['modal.close'], 'Close Preview')
    assert.equal(en['modal.unsupportedMedia'], 'Preview not supported for this file format')
  })
})

/**
 * The two ways an item leaves the preview: into the conversation, or into the
 * local library. The save half is only offered when the caller can honour it,
 * which is how a library item — already local — avoids being saved twice.
 */
describe('AssetPreviewModal dual actions', () => {
  it('offers 收藏到本地 next to 加入对话 when the caller can save', () => {
    assert.match(modalJsx, /\{typeof onSaveToLocal === 'function' \? \(/)
    assert.match(modalJsx, /className="omnimux-assets-modal-save"/)
    assert.match(modalJsx, /leadingIcon=\{<StarIcon size=\{14\} filled=\{saved\} \/>\}/)
    assert.match(modalJsx, /\{saved \? t\('modal\.savedToLocal'\) : t\('modal\.saveToLocal'\)\}/)
  })

  it('runs the save through the handler and stops the click from closing the preview', () => {
    const start = modalJsx.indexOf('const handleSave')
    const handler = modalJsx.slice(start, modalJsx.indexOf('return (', start))
    assert.match(handler, /event\?\.stopPropagation\(\)/)
    assert.match(handler, /if \(saved \|\| saving\) return/)
    assert.match(handler, /onSaveToLocal\?\.\(item\)/)
  })

  it('reports the saved and in-flight state on the control', () => {
    assert.match(modalJsx, /aria-pressed=\{saved \? 'true' : 'false'\}/)
    assert.match(modalJsx, /disabled=\{saved \|\| saving\}/)
  })

  it('localizes the save action in zh and en', () => {
    assert.equal(zh['modal.saveToLocal'], '收藏到本地')
    assert.equal(zh['modal.savedToLocal'], '已收藏')
    assert.equal(en['modal.saveToLocal'], 'Save to Local')
    assert.equal(en['modal.savedToLocal'], 'Saved')
  })

  it('inks the saved plate with tokens so 已保存 survives a reopen', () => {
    const saved = stylesJs.slice(stylesJs.indexOf('.omnimux-assets-modal-save[aria-pressed="true"]'))
    assert.match(saved, /background: var\(--dsw-alias-label-primary\)/)
    assert.match(saved, /color: var\(--dsw-alias-label-primary-foreground\)/)
    assert.doesNotMatch(saved.slice(0, saved.indexOf('}')), /brand-primary|interactive-bg-hover-accent/)
  })
})

/**
 * A cloud row can be a voice or a body of text, and neither zooms like a
 * picture: the voice gets a player, the text gets its whole body.
 */
describe('AssetPreviewModal media kinds', () => {
  it('plays an audio item instead of calling it unsupported', () => {
    assert.match(modalJsx, /const isAudio = item\.kind === 'audio' && Boolean\(item\.previewUrl\) && !broken/)
    assert.match(modalJsx, /className="omnimux-assets-modal-audio"/)
    assert.match(modalJsx, /\) : isAudio \? \(/)
  })

  it('renders a text item unclamped, before falling back to unsupported', () => {
    assert.match(modalJsx, /const text = typeof item\.text === 'string' \? item\.text : ''/)
    assert.match(modalJsx, /\) : text !== '' \? \(/)
    assert.match(modalJsx, /className="omnimux-assets-modal-text">\{text\}</)
  })

  it('styles both with tokens only', () => {
    const audio = stylesJs.slice(stylesJs.indexOf('.omnimux-assets-modal-audio'))
    assert.match(audio, /background: var\(--dsw-alias-bg-module-platform\)/)
    const text = stylesJs.slice(stylesJs.indexOf('.omnimux-assets-modal-text \{'))
    assert.match(text, /color: var\(--dsw-alias-label-secondary\)/)
    assert.match(text, /white-space: pre-wrap/)
  })
})

/**
 * Issue #3058：官方音色详情 preview-only 边界。
 * purpose='official-voice-preview' 的详情不渲染「加入对话」与「保存到本地」，
 * 不调用默认 addMediaToConversation 或自定义加入回调，也不留空 footer 占位。
 * 普通资产动作不变——只追加用途断言，不删既有契约。
 */
describe('AssetPreviewModal - official voice preview boundary (Issue #3058)', () => {
  it('derives preview-only from item.preview.purpose or the carried source row', () => {
    assert.match(modalJsx, /isOfficialVoicePreview|officialVoicePreview|preview\?\.purpose|sourceAsset\?\.preview\?\.purpose/)
  })

  it('renders no footer actions at all for an official voice preview item', () => {
    // 加入对话与保存按钮整簇不渲染（无空占位）
    assert.match(modalJsx, /isOfficialVoicePreview \? null : \(\s*<footer/)
  })

  it('the add handler refuses an official voice preview before dispatching', () => {
    assert.match(modalJsx, /const handleAdd = \(event\) => \{[\s\S]{0,400}isOfficialVoicePreview|officialVoicePreview|preview\?\.purpose/)
  })
})

describe('AssetPreviewModal - official voice audio failure copy (Issue #3058 PM copy fix)', () => {
  it('shows the approved 试听暂不可用 copy on audio error, never the format unsupported text', () => {
    // PM 核定：verified 详情 audio onError 走既有提示载体 +
    // 'cloud.preview.failed'（试听暂不可用，请稍后重试。），不落入
    // modal.unsupportedMedia 格式错误空态；未验证空描述同样不出格式提示；
    // header title 维持原 name，不新增 badge/errorbar/button。
    assert.match(modalJsx, /const officialPreviewFailed = isOfficialVoicePreview/)
    assert.match(modalJsx, /officialPreviewFailed \? \([\s\S]{0,400}t\('cloud\.preview\.failed'\)/)
    assert.match(modalJsx, /title=\{item\.title\}/)
  })
})

describe('AssetPreviewModal audio stage, video key reset, and added feedback reset', () => {
  it('mounts keyed video, centered audio artwork plinth, and dark-mode color-scheme', () => {
    assert.match(modalJsx, /<video\s+key=\{itemKey\}/)
    assert.match(modalJsx, /className="omnimux-assets-modal-media-wrap omnimux-assets-modal-audio-stage"/)
    assert.match(modalJsx, /className="omnimux-assets-modal-audio-artwork"/)
    assert.match(modalJsx, /<AudioIcon size=\{28\} \/>/)
    assert.match(modalJsx, /setAdded\(false\)/)
    assert.match(stylesJs, /\.omnimux-assets-modal-audio-stage/)
    assert.match(stylesJs, /\.omnimux-assets-modal-audio-artwork/)
    assert.match(stylesJs, /body\[data-ds-dark-theme\] \.omnimux-assets-modal-audio\s*\{\s*color-scheme:\s*dark;/)
  })
})
