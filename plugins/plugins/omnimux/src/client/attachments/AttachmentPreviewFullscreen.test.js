import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

describe('AttachmentPreviewModal fullscreen stacking and routing', () => {
  it('elevates AttachmentPreviewModal above navigation chrome and routes plain image attachments to fullscreen host', () => {
    const modalStyles = readFileSync(join(here, 'modalStyles.ts'), 'utf8');
    const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8');
    const traySrc = readFileSync(join(here, 'AttachmentTray.tsx'), 'utf8');

    assert.match(modalStyles, /\.omx-att-preview\s*\{[^}]*z-index:\s*2147482400;[^}]*-webkit-app-region:\s*no-drag;/s);
    assert.match(stylesCss, /\.omx-att-preview\s*\{[^}]*z-index:\s*2147482400;[^}]*-webkit-app-region:\s*no-drag;/s);
    assert.match(traySrc, /hasFullscreenHost/);
    assert.match(traySrc, /openFullscreenPreview/);
    assert.match(traySrc, /hasSideMeta/);
  });
});
