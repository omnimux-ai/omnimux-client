import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const hostSrc = readFileSync(join(here, 'ImageNodeInlineToolHost.tsx'), 'utf8');
const materialNodeSrc = readFileSync(join(here, '../MaterialNode/index.tsx'), 'utf8');
const cssSrc = readFileSync(join(here, '../../../theme/image-tools.css'), 'utf8');

test('ImageNodeInlineToolHost renders anchored slots without fullscreen modal portals and gates Escape via hasImageInlineSlots', () => {
  assert.doesNotMatch(hostSrc, /createPortal/);
  assert.doesNotMatch(hostSrc, /wf-imgtool-backdrop/);
  assert.match(hostSrc, /data-image-inline-overlay/);
  assert.match(hostSrc, /data-image-inline-top-bar/);
  assert.match(hostSrc, /data-image-inline-bottom-panel/);
  assert.match(hostSrc, /inverseScaleForZoom\(zoom\)/);
  assert.match(hostSrc, /top:\s*-\(topOffset\s*\*\s*counterScale\)/);
  assert.match(hostSrc, /open:\s*active && slot === 'overlay' && Boolean\(onDismiss\)/);
  assert.match(hostSrc, /stopToolbarNativeEvent/);
  assert.match(hostSrc, /useCanvasDismissLayer/);
  assert.match(materialNodeSrc, /const hasImageInlineSlots =/);
  assert.match(materialNodeSrc, /showFloatingPill && !hasImageInlineSlots/);
  assert.match(materialNodeSrc, /panelVisible && !isSrtSubtitle && !hasImageInlineSlots/);
  assert.match(materialNodeSrc, /onDismiss=\{hasImageInlineSlots \? imageTools\.closeMode : undefined\}/);
});

test('image-tools.css defines opaque token-backed inline host containers with max-content width', () => {
  for (const cls of [
    '.wf-imgtool-inline-host-top',
    '.wf-imgtool-inline-host-overlay',
    '.wf-imgtool-inline-host-bottom',
    '.wf-imgtool-inline-capsule',
    '.wf-imgtool-inline-panel',
  ]) {
    assert.ok(cssSrc.includes(cls), `missing CSS class ${cls}`);
  }
  const topHost = cssSrc.match(/\.wf-imgtool-inline-host-top\s*\{[^}]*\}/)?.[0] ?? '';
  const bottomHost = cssSrc.match(/\.wf-imgtool-inline-host-bottom\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(topHost, /width:\s*max-content;/);
  assert.match(bottomHost, /width:\s*max-content;/);
  const capsule = cssSrc.match(/\.wf-imgtool-inline-capsule\s*\{[^}]*\}/)?.[0] ?? '';
  const panel = cssSrc.match(/\.wf-imgtool-inline-panel\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(capsule, /var\(--dsw-alias-bg-elevated/);
  assert.match(panel, /var\(--dsw-alias-bg-elevated/);
});
