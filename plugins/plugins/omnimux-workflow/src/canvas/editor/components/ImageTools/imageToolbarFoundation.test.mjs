import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const floatingPillSrc = readFileSync(join(here, '../FloatingTopPill.tsx'), 'utf8');
const processorSrc = readFileSync(join(here, 'imageCanvasProcessor.ts'), 'utf8');
const runnerSrc = readFileSync(join(here, 'derivedImageNodeRunner.ts'), 'utf8');
const lightboxSrc = readFileSync(join(here, 'ImageLightboxModal.tsx'), 'utf8');
const toolsHookSrc = readFileSync(join(here, 'useImageNodeTools.ts'), 'utf8');

test('FloatingTopPill declares handleOpenSubmenu once above early return and portals inside canvas root', () => {
  const declMatches = floatingPillSrc.match(/const handleOpenSubmenu = useCallback/g) ?? [];
  assert.equal(declMatches.length, 1, 'handleOpenSubmenu must be declared exactly once');
  const declIndex = floatingPillSrc.indexOf('const handleOpenSubmenu = useCallback');
  const earlyReturnIndex = floatingPillSrc.indexOf('if (!visible) return null;');
  assert.ok(declIndex > 0 && earlyReturnIndex > declIndex, 'handleOpenSubmenu must precede early return');
  const overflowIdx = floatingPillSrc.indexOf('overflowActions.map');
  assert.ok(overflowIdx > earlyReturnIndex, 'overflowActions.map must appear after early return');
  assert.ok(!floatingPillSrc.slice(overflowIdx).includes('useCallback('), 'no hooks inside overflowActions.map');
  const portalTargets = floatingPillSrc.match(/portalContainer \?\? document\.body/g) ?? [];
  assert.equal(portalTargets.length, 3, 'actionMenu, submenu, and moreMenu must share portalContainer');
});

test('imageCanvasProcessor releases object URL only after PNG export completes', () => {
  assert.match(processorSrc, /release:\s*\(\) => void/);
  const blobIdx = processorSrc.indexOf('await canvasToPngBlob(canvas)');
  const releaseIdx = processorSrc.indexOf('loaded.release()');
  assert.ok(blobIdx > 0 && releaseIdx > blobIdx, 'object URL must be revoked after canvasToPngBlob');
  assert.match(processorSrc, /canvas\.width = 0;\s*canvas\.height = 0;/);
});

test('derivedImageNodeRunner catches startNodeExecution rejections', () => {
  assert.match(runnerSrc, /Promise\.resolve\(start\(targetNodeId\)\)[\s\S]*?\.catch\(/);
});

test('ImageLightboxModal binds non-passive wheel listener and blocks zoom key propagation', () => {
  assert.match(lightboxSrc, /addEventListener\('wheel', onWheel, \{ passive: false \}\)/);
  assert.match(lightboxSrc, /event\.key === '\+'[\s\S]*?event\.preventDefault\(\);\s*event\.stopPropagation\(\);/);
});

test('useImageNodeTools allows concurrent derived image spawns without source toolbar locks and resets lightbox when previewUrl clears', () => {
  assert.doesNotMatch(toolsHookSrc, /const rotatingRef = useRef\(false\);/);
  assert.doesNotMatch(toolsHookSrc, /const croppingRef = useRef\(false\);/);
  assert.doesNotMatch(toolsHookSrc, /const splittingRef = useRef\(false\);/);
  assert.match(toolsHookSrc, /if \(mode === 'lightbox' && !previewUrl\)/);
  assert.match(toolsHookSrc, /mode === 'crop' && \(!previewUrl \|\| isOffline \|\| isGenerating\)/);
});

test('cropImageToBlob cleans up canvas dimensions and releases object URL in finally', () => {
  const cropIdx = processorSrc.indexOf('export async function cropImageToBlob');
  assert.ok(cropIdx > 0, 'cropImageToBlob must be exported');
  const cropSrc = processorSrc.slice(cropIdx, processorSrc.indexOf('export async function compositeAnnotationsToBlob'));
  assert.match(cropSrc, /finally\s*\{\s*canvas\.width = 0;\s*canvas\.height = 0;\s*loaded\.release\(\);/);
});

test('compositeAnnotationsToBlob cleans up resources and useImageNodeTools resets annotate mode safely', () => {
  const annIdx = processorSrc.indexOf('export async function compositeAnnotationsToBlob');
  assert.ok(annIdx > 0, 'compositeAnnotationsToBlob must be exported');
  const annSrc = processorSrc.slice(annIdx);
  assert.match(annSrc, /finally\s*\{\s*canvas\.width = 0;\s*canvas\.height = 0;\s*loaded\.release\(\);/);
  assert.doesNotMatch(toolsHookSrc, /const annotatingRef = useRef\(false\);/);
  assert.match(toolsHookSrc, /mode === 'annotate' && \(!previewUrl \|\| isOffline \|\| isGenerating\)/);
});

test('all 13 image-tool modal overlays portal to document.body with wf-canvas-root token scope', () => {
  const portalHelperFiles = [
    'CustomizeToolbarModal.tsx',
    'ImageLightboxModal.tsx',
    'ImageCropOverlay.tsx',
    'ImageAnnotateOverlay.tsx',
    'MultiAnglePanel.tsx',
    'RelightPanel.tsx',
    'EmotionAdjustOverlay.tsx',
    'ImageMaskEditorOverlay.tsx',
    'ElementEditOverlay.tsx',
    'OutpaintOverlay.tsx',
    'ImageWatermarkRemoveOverlay.tsx',
    'ImageUpscaleModal.tsx',
    'ImageCutoutModal.tsx',
  ];
  for (const file of portalHelperFiles) {
    const src = readFileSync(join(here, file), 'utf8');
    assert.ok(!src.includes("document.querySelector('.wf-canvas-root')"), `${file} must not portal inside .wf-canvas-root`);
    assert.ok(src.includes('getImageToolOverlayPortalRoot()'), `${file} must use getImageToolOverlayPortalRoot()`);
    assert.ok(src.includes('wf-canvas-root'), `${file} backdrop must include wf-canvas-root token scope`);
  }
});

test('image-tools.css opts 3D spheres and full-round controls out of host superellipse corner-shape', () => {
  const css = readFileSync(join(here, '../../../theme/image-tools.css'), 'utf8');
  const sphereBlock = css.match(/\.wf-imgtool-sphere\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(sphereBlock, /border-radius:\s*50%;/);
  assert.match(sphereBlock, /corner-shape:\s*round;/);
  for (const selector of [
    '.wf-imgtool-swatch',
    '.wf-imgtool-switch',
    '.wf-imgtool-switch__thumb',
    '.wf-imgtool-segmented',
    '.wf-imgtool-segmented__btn',
    '.wf-imgtool-sphere-arrow',
    '.wf-imgtool-emotion-dot',
    '.wf-imgtool-emotion-dot-core',
  ]) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const block = css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? '';
    assert.match(block, /corner-shape:\s*round;/, `${selector} must declare corner-shape: round`);
  }
});
