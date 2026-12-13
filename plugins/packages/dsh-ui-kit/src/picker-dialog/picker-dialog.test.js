import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  MEDIA_PICKER_CSS,
  MODAL_CLOSE_BUTTON_CSS,
  PICKER_CARD_WIDTH,
  PICKER_DEFAULT_LAYOUT,
  PICKER_DIALOG_CLASS,
  PICKER_GRID_GAP,
  PICKER_MEDIA_ROOT_CLASS,
  PICKER_MEDIA_VARIANT_CLASS,
  buildPickerDialogShellCss,
  ensureMediaPickerStyles,
  ensureModalCloseButtonStyles,
  injectStyleOnce,
  pickerDialogWidth,
  pickerExpectedWidthFromLayout,
} from './contract.js'

const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(here, '../..')

describe('dsh-ui-kit/picker-dialog shared contract & build artifacts', () => {
  it('computes 6-column 1016px canonical picker dialog width and validates zero bare colors or middle dots', () => {
    assert.equal(PICKER_DIALOG_CLASS, 'omx-pick-dialog')
    assert.equal(PICKER_DEFAULT_LAYOUT.columns, 6)
    assert.equal(PICKER_DEFAULT_LAYOUT.cardWidth, 156)
    assert.equal(pickerExpectedWidthFromLayout(PICKER_DEFAULT_LAYOUT), 1016)
    assert.equal(pickerDialogWidth({ columns: 6, cardWidth: 156 }), 'calc(6 * 156px + 5 * 16px)')
    assert.equal(pickerDialogWidth({ columns: 1, cardWidth: PICKER_CARD_WIDTH }), 'calc(1 * 264px)')
    assert.equal(PICKER_GRID_GAP, 16)

    const shellCss = buildPickerDialogShellCss({
      rootClasses: [PICKER_MEDIA_ROOT_CLASS],
      tabHeaderClasses: [`.${PICKER_MEDIA_VARIANT_CLASS}`],
    })
    assert.ok(shellCss.includes('min(92vw, var(--omnimux-pick-dialog-width'))
    assert.ok(shellCss.includes('.dshUk-Dialog-body:has(.omx-media-pick)'))
    assert.ok(shellCss.includes('.omx-pick-dialog {\n  overflow: visible !important;'))
    assert.ok(shellCss.includes('contentClassName'))
    assert.ok(shellCss.includes('verify:picker'))
    assert.ok(!shellCss.includes('--omx-'))
    assert.ok(MEDIA_PICKER_CSS.includes('.omx-media-pick,\n.omx-media-pick *'))
    assert.ok(MEDIA_PICKER_CSS.includes('.omx-asset-pick-card__thumb {\n  position: relative;\n  width: 100%;\n  aspect-ratio: 1 / 1;\n  box-sizing: border-box;'))
    assert.ok(MEDIA_PICKER_CSS.includes('.omx-asset-pick-card--add .omx-asset-pick-card__thumb--add {\n  box-sizing: border-box;'))

    const files = readdirSync(here).filter((name) => !name.endsWith('.test.js') && (name.endsWith('.ts') || name.endsWith('.tsx') || name.endsWith('.js')))
    for (const file of files) {
      const text = readFileSync(join(here, file), 'utf8')
      assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b/, `${file} must not hardcode hex colors`)
      assert.doesNotMatch(text, /\brgba?\s*\(/i, `${file} must not hardcode rgb/rgba colors`)
      assert.doesNotMatch(text, /transition\s*:\s*all\b/i, `${file} must not use transition: all`)
      assert.doesNotMatch(text, /·/, `${file} must not contain middle dots`)
    }
  })

  it('injectStyleOnce, ensureModalCloseButtonStyles, and ensureMediaPickerStyles are idempotent', () => {
    const appended = []
    const fakeDoc = {
      getElementById: (id) => appended.find((node) => node.id === id) ?? null,
      createElement: () => ({ id: '', textContent: '' }),
      head: { appendChild: (node) => appended.push(node) },
    }
    injectStyleOnce('test-style', '.a{}', fakeDoc)
    injectStyleOnce('test-style', '.b{}', fakeDoc)
    assert.equal(appended.length, 1)
    assert.equal(appended[0].textContent, '.a{}')

    appended.length = 0
    ensureModalCloseButtonStyles(fakeDoc)
    ensureModalCloseButtonStyles(fakeDoc)
    assert.equal(appended.length, 1)
    assert.equal(appended[0].textContent, MODAL_CLOSE_BUTTON_CSS)

    appended.length = 0
    ensureMediaPickerStyles(fakeDoc)
    ensureMediaPickerStyles(fakeDoc)
    assert.equal(appended.length, 3)
    assert.equal(appended[2].textContent, MEDIA_PICKER_CSS)
  })

  it('keeps ModalCloseButton compliant with exempt-ui01 and responsive external-to-inset header clearance', () => {
    const closeSrc = readFileSync(join(here, 'ModalCloseButton.tsx'), 'utf8')
    assert.match(closeSrc, /<button[^>]*>\s*\{\s*\/\*\s*\/\/\s*exempt-ui01:/)
    assert.match(MODAL_CLOSE_BUTTON_CSS, /@media \(max-width:\s*1280px\)/)
    assert.match(MEDIA_PICKER_CSS, /@media \(max-width:\s*1280px\)\s*\{\s*\.omx-picker-header\s*\{\s*padding-right:\s*60px;/s)
    assert.match(MEDIA_PICKER_CSS, /data-drag-over="true"/)
    assert.ok(MEDIA_PICKER_CSS.includes('.omx-picker-header-leading'))
    assert.ok(MEDIA_PICKER_CSS.includes('.omx-picker-load-more'))
    const pickerCardSrc = readFileSync(join(here, 'PickerCard.tsx'), 'utf8')
    assert.ok(pickerCardSrc.includes('thumbUrl?: string'))
    const dialogBaseSrc = readFileSync(join(here, 'MediaPickerDialogBase.tsx'), 'utf8')
    assert.ok(dialogBaseSrc.includes('headerLeading?: ReactNode'))
    assert.ok(dialogBaseSrc.includes('filterItemsLocally?: boolean'))
    assert.ok(dialogBaseSrc.includes('onLoadMore?: () => void'))
    assert.equal(existsSync(join(pkgRoot, 'lib/picker-dialog.js')), true)
    assert.equal(existsSync(join(pkgRoot, 'lib/picker-dialog.d.ts')), true)
  })
})
