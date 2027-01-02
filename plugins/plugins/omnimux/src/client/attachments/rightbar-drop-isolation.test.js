import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginsRoot = resolve(here, '../../../..');

function readPluginSource(relPath) {
  return readFileSync(resolve(pluginsRoot, relPath), 'utf8');
}

describe('rightbar non-modal file dropzones call stopPropagation()', () => {
  it('guards social publish composer media drop', () => {
    const src = readPluginSource('omnimux-social/src/client/PublishComposer.jsx');
    const zoneIdx = src.indexOf('className="omnimux-social-dropzone"');
    assert.ok(zoneIdx >= 0, 'PublishComposer dropzone missing');
    const idx = src.indexOf('onDrop={(e) => {', zoneIdx);
    assert.ok(idx >= 0, 'PublishComposer drop handler missing');
    const snippet = src.slice(idx, idx + 140);
    assert.match(snippet, /e\.preventDefault\(\)/);
    assert.match(snippet, /e\.stopPropagation\(\)/);
  });

  it('guards products cover dropzone', () => {
    const src = readPluginSource('omnimux-products/src/client/ProductMediaSection.jsx');
    const idx = src.indexOf('const handleDrop = (event) => {');
    assert.ok(idx >= 0, 'ProductMediaSection CoverDropzone handleDrop missing');
    const snippet = src.slice(idx, idx + 140);
    assert.match(snippet, /event\.preventDefault\(\)/);
    assert.match(snippet, /event\.stopPropagation\(\)/);
  });

  it('guards clip media library, timeline file drop, and custom font drop', () => {
    const assetsSrc = readPluginSource('omnimux-clip/src/client/openreel/web/components/editor/AssetsPanel.tsx');
    const assetsIdx = assetsSrc.indexOf('const handleDrop = useCallback(');
    assert.ok(assetsIdx >= 0, 'AssetsPanel handleDrop missing');
    assert.match(assetsSrc.slice(assetsIdx, assetsIdx + 160), /e\.stopPropagation\(\)/);

    const timelineSrc = readPluginSource('omnimux-clip/src/client/openreel/web/components/editor/Timeline.tsx');
    const marker = '// External OS file drop (e.g. from Windows Explorer)';
    const tlIdx = timelineSrc.indexOf(marker);
    assert.ok(tlIdx >= 0, 'Timeline external drop handler missing');
    assert.match(timelineSrc.slice(tlIdx, tlIdx + 180), /e\.stopPropagation\(\)/);

    const textSrc = readPluginSource('omnimux-clip/src/client/openreel/web/components/editor/inspector/TextSection.tsx');
    const fontIdx = textSrc.indexOf('void handleCustomFontSelect(event.dataTransfer.files');
    assert.ok(fontIdx >= 0, 'TextSection custom font drop missing');
    const fontBlock = textSrc.slice(Math.max(0, fontIdx - 180), fontIdx + 80);
    assert.match(fontBlock, /event\.stopPropagation\(\)/);
  });

  it('guards both director reference image dropzones', () => {
    const src = readPluginSource('omnimux-workflow/src/director/vendor/components/canvas-director-workbench.tsx');
    const matches = src.match(/onDrop=\{\(event\) => \{[^}]*uploadSceneReference[^}]*\}\}/g) ?? [];
    assert.equal(matches.length, 2, 'Expected both director reference dropzones');
    for (const block of matches) {
      assert.match(block, /event\.stopPropagation\(\)/);
    }
  });
});
