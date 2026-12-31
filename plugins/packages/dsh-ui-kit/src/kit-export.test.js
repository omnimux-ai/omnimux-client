import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const libJsPath = join(root, 'lib/index.js')
const libDtsPath = join(root, 'lib/index.d.ts')
const socialLibJsPath = join(root, 'lib/social-card.js')
const socialLibDtsPath = join(root, 'lib/social-card.d.ts')
const pickerLibJsPath = join(root, 'lib/picker-dialog.js')
const pickerLibDtsPath = join(root, 'lib/picker-dialog.d.ts')
const pickerPrimitivesJsPath = join(root, 'lib/picker-primitives.js')
const pickerPrimitivesDtsPath = join(root, 'lib/picker-primitives.d.ts')
const actionCardLibJsPath = join(root, 'lib/action-card.js')
const actionCardLibDtsPath = join(root, 'lib/action-card.d.ts')
const durationLibJsPath = join(root, 'lib/duration-control.js')
const durationLibDtsPath = join(root, 'lib/duration-control.d.ts')
const srcIndexPath = join(root, 'src/index.ts')

const EXPECTED_PICKER_EXPORTS = [
  'PICKER_DIALOG_CLASS',
  'PICKER_MEDIA_VARIANT_CLASS',
  'PICKER_MEDIA_ROOT_CLASS',
  'PICKER_CARD_WIDTH',
  'PICKER_GRID_GAP',
  'PICKER_DEFAULT_LAYOUT',
  'pickerDialogWidth',
  'pickerExpectedWidthFromLayout',
  'buildPickerDialogShellCss',
  'injectStyleOnce',
  'ensureModalCloseButtonStyles',
  'ensureMediaPickerStyles',
  'ModalCloseButton',
  'PickerHeaderTabs',
  'PickerToolbar',
  'PickerFilterPills',
  'PickerSearchInput',
  'PickerFooter',
  'PickerEmpty',
  'PickerAddCard',
  'PickerCard',
  'MediaPickerDialog',
]

const EXPECTED_SOCIAL_EXPORTS = [
  'SocialPostCard',
  'SocialSearchToolView',
  'MasonryGrid',
  'SocialPlatformMark',
  'parseSocialToolBlock',
  'resolveSocialCardArchetype',
  'resolveOutlierBadges',
]

const EXPECTED_EXPORTS = [
  "Button",
  "IconButton",
  "SearchField",
  "InputField",
  "DropdownSelect",
  "Toolbar",
  "FilterBar",
  "Divider",
  "ModalDialog",
  "ConfirmModal",
  "EmptyState",
  "StageContainer",
  "PageHeader",
  "StatBar",
  "GenWaveCard",
  "Tabs",
  "ComposerCard",
  "IconSendOutline16",
  "IconStopFill16",
  "createStageStore",
  "createSidebarEntry",
  "createWorkbenchStageStore",
  "createWorkbenchSidebarEntry",
  // P0 & P1 additions
  "Badge",
  "SelectableTile",
  "Switch",
  "CopyButton",
  "Table",
  "TableHeader",
  "TableBody",
  "TableRow",
  "TableCell",
  "TableHead",
  "DataTable",
  "MediaCard",
  "CardGrid",
  "Drawer",
  "DrawerPortal",
  "copyToClipboard",
  "trapFocus",
  "focusFirstDescendant",
  "createPortalSafe",
  "resolvePortalContainer",
  "AnimatedNumber",
  "IconSwap",
  "ensureMotionTokens",
  "MOTION_TOKENS_CSS",
  "MOTION_VARS",
  "getPrefersReducedMotion",
  "usePrefersReducedMotion",
  "usePresence",
  "ACCENT_CHANGE_EVENT",
  "ACCENT_DATA_ATTR",
  "ACCENT_PRESET_IDS",
  "ACCENT_PRESETS",
  "ACCENT_STORAGE_KEY",
  "ACCENT_TOKENS_CSS",
  "applyAccentPreset",
  "DEFAULT_ACCENT_PRESET",
  "ensureAccentTokens",
  "initAccentPreference",
  "isAccentPresetId",
  "normalizeAccentPreset",
  "readAccentPreset",
  "subscribeAccentPreset",
  "ensureMaterialTokens",
  "L1_SURFACE_ATTR",
  "L1_SURFACE_VALUE",
  "MATERIAL_TOKENS_CSS",
  "MATERIAL_VARS",
  "ChecklistActionCardBody",
  "DurationControl",
  "TAB_ORDER_CHANGE_EVENT",
  "applyTabOrder",
  "computeDragReorderLayout",
  "normalizeTabOrder",
  "readTabOrder",
  "reorderTabIds",
  "resolveDragTargetIndex",
  "resolveInitialTabId",
  "writeTabOrder",
]

function extractEsmExports(code) {
  const exportIndex = code.lastIndexOf('export {')
  if (exportIndex === -1) return []
  const closeIndex = code.indexOf('}', exportIndex)
  if (closeIndex === -1) return []
  const block = code.slice(exportIndex + 'export {'.length, closeIndex)
  return block
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

describe('dsh-ui-kit export contract', () => {
  it('verifies that lib/index.js exists and exports all required runtime symbols', () => {
    assert.ok(existsSync(libJsPath), 'lib/index.js must exist (run pnpm build first)')
    const code = readFileSync(libJsPath, 'utf8')
    const exportedSymbols = new Set(extractEsmExports(code))

    for (const name of EXPECTED_EXPORTS) {
      assert.ok(
        exportedSymbols.has(name),
        'Missing expected export "' + name + '" in lib/index.js exports: ' + Array.from(exportedSymbols).join(', ')
      )
    }
  })

  it('verifies that lib/index.d.ts exists and declares all component & function exports', () => {
    assert.ok(existsSync(libDtsPath), 'lib/index.d.ts must exist (run pnpm build first)')
    const dts = readFileSync(libDtsPath, 'utf8')
    for (const name of EXPECTED_EXPORTS) {
      assert.ok(
        dts.includes(name),
        'lib/index.d.ts must declare "' + name + '"'
      )
    }
  })

  it('verifies that src/index.ts declares all expected exports', () => {
    const src = readFileSync(srcIndexPath, 'utf8')
    for (const name of EXPECTED_EXPORTS) {
      assert.ok(
        src.includes(name),
        'src/index.ts must export "' + name + '"'
      )
    }
  })

  it('verifies that lib/social-card.js and lib/social-card.d.ts export shared social card symbols', () => {
    assert.ok(existsSync(socialLibJsPath), 'lib/social-card.js must exist (run pnpm build first)')
    assert.ok(existsSync(socialLibDtsPath), 'lib/social-card.d.ts must exist (run pnpm build first)')
    const code = readFileSync(socialLibJsPath, 'utf8')
    const dts = readFileSync(socialLibDtsPath, 'utf8')
    const exportedSymbols = new Set(extractEsmExports(code))
    for (const name of EXPECTED_SOCIAL_EXPORTS) {
      assert.ok(exportedSymbols.has(name), `Missing social-card export "${name}" in lib/social-card.js`)
      assert.ok(dts.includes(name), `lib/social-card.d.ts must declare "${name}"`)
    }
  })

  it('verifies that lib/picker-dialog.js and lib/picker-dialog.d.ts export shared picker dialog symbols', () => {
    assert.ok(existsSync(pickerLibJsPath), 'lib/picker-dialog.js must exist (run pnpm build first)')
    assert.ok(existsSync(pickerLibDtsPath), 'lib/picker-dialog.d.ts must exist (run pnpm build first)')
    const code = readFileSync(pickerLibJsPath, 'utf8')
    const dts = readFileSync(pickerLibDtsPath, 'utf8')
    const exportedSymbols = new Set(extractEsmExports(code))
    for (const name of EXPECTED_PICKER_EXPORTS) {
      assert.ok(exportedSymbols.has(name), `Missing picker-dialog export "${name}" in lib/picker-dialog.js`)
      assert.ok(dts.includes(name), `lib/picker-dialog.d.ts must declare "${name}"`)
    }
    assert.ok(existsSync(pickerPrimitivesJsPath), 'lib/picker-primitives.js must exist')
    assert.ok(existsSync(pickerPrimitivesDtsPath), 'lib/picker-primitives.d.ts must exist')
    const primCode = readFileSync(pickerPrimitivesJsPath, 'utf8')
    const importSpecs = [...primCode.matchAll(/^(?:import|export)\s+(?:[^'"]*\s+from\s+)?["']([^"']+)["']/gm)].map((m) => m[1])
    assert.deepEqual(
      importSpecs.filter((s) => s !== 'react' && s !== 'react/jsx-runtime'),
      [],
      `picker-primitives must only import react/react-jsx-runtime, got: ${importSpecs.join(', ')}`,
    )
    assert.doesNotMatch(primCode, /\.css["']/, 'picker-primitives must stay free of CSS imports')
  })

  it('verifies that lib/action-card.js and lib/action-card.d.ts export ChecklistActionCardBody', () => {
    assert.ok(existsSync(actionCardLibJsPath), 'lib/action-card.js must exist (run pnpm build first)')
    assert.ok(existsSync(actionCardLibDtsPath), 'lib/action-card.d.ts must exist (run pnpm build first)')
    const code = readFileSync(actionCardLibJsPath, 'utf8')
    const dts = readFileSync(actionCardLibDtsPath, 'utf8')
    const exportedSymbols = new Set(extractEsmExports(code))
    assert.ok(exportedSymbols.has('ChecklistActionCardBody'), 'Missing ChecklistActionCardBody in lib/action-card.js')
    assert.ok(dts.includes('ChecklistActionCardBody'), 'lib/action-card.d.ts must declare ChecklistActionCardBody')
  })

  it('verifies that lib/duration-control.js is primitives-free and exports DurationControl', () => {
    assert.ok(existsSync(durationLibJsPath), 'lib/duration-control.js must exist (run pnpm build first)')
    assert.ok(existsSync(durationLibDtsPath), 'lib/duration-control.d.ts must exist (run pnpm build first)')
    const code = readFileSync(durationLibJsPath, 'utf8')
    const dts = readFileSync(durationLibDtsPath, 'utf8')
    const exportedSymbols = new Set(extractEsmExports(code))
    assert.ok(exportedSymbols.has('DurationControl'), 'Missing DurationControl in lib/duration-control.js')
    assert.ok(dts.includes('DurationControl'), 'lib/duration-control.d.ts must declare DurationControl')
    const importSpecs = [...code.matchAll(/^(?:import|export)\s+(?:[^'"]*\s+from\s+)?["']([^"']+)["']/gm)].map((m) => m[1])
    assert.deepEqual(
      importSpecs.filter((s) => s !== 'react' && s !== 'react/jsx-runtime'),
      [],
      `duration-control must not import host primitives or extra runtime deps, got: ${importSpecs.join(', ')}`,
    )
  })

  it('verifies that src/tabs/tab-order.js and .d.ts exist and are zero-dependency', () => {
    const tabOrderJsPath = join(root, 'src/tabs/tab-order.js')
    const tabOrderDtsPath = join(root, 'src/tabs/tab-order.d.ts')
    assert.ok(existsSync(tabOrderJsPath), 'src/tabs/tab-order.js must exist')
    assert.ok(existsSync(tabOrderDtsPath), 'src/tabs/tab-order.d.ts must exist')
    const code = readFileSync(tabOrderJsPath, 'utf8')
    assert.doesNotMatch(code, /^\s*import\s+/m, 'tab-order.js must remain zero-dependency')
  })

  it('verifies that no raw hex/rgb/rgba colors exist in src/**/*.module.css or src/**/*.tsx', () => {
    function scanDir(dir) {
      const entries = readdirSync(dir, { withFileTypes: true })
      for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          scanDir(full)
        } else if (entry.name.endsWith('.module.css') || entry.name.endsWith('.tsx')) {
          const content = readFileSync(full, 'utf8')
          const hexMatches = content.match(/#[0-9A-Fa-f]{3,8}/g)
          if (hexMatches) {
            assert.fail('Found raw hex color(s) in ' + full + ': ' + hexMatches.join(', '))
          }
          const lines = content.split(String.fromCharCode(10))
          lines.forEach((line, idx) => {
            if ((line.includes('rgb(') || line.includes('rgba(')) && !line.includes('var(')) {
              assert.fail('Found raw rgb/rgba color in ' + full + ':' + (idx + 1) + ' -> ' + line.trim())
            }
          })
        }
      }
    }
    scanDir(join(root, 'src'))
  })
})
