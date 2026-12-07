import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

async function loadDrawerMenuHandlers() {
  const output = await require('esbuild').build({
    entryPoints: [join(here, 'drawerMenuHandlers.ts')],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', output.outputFiles[0].text)(
    mod,
    mod.exports,
    (name) => require(name),
  );
  return mod.exports;
}

const { createConversationItem } = await loadDrawerMenuHandlers();

test('createConversationItem：保留真实媒体类型、规范化工作流 URL 并透传时长与 prompt', () => {
  const videoItem = createConversationItem(
    {
      id: 'node-vid-1',
      name: 'depth-clip.mp4',
      type: 'video',
      previewUrl: '/api/local-file?path=%2Ftmp%2Fdepth-clip.mp4',
      real_path: '/tmp/depth-clip.mp4',
      duration: 24,
      prompt: '深景运动渲染',
    },
    'canvas',
  );

  assert.equal(videoItem.sourcePlugin, 'omnimux-workflow');
  assert.equal(videoItem.kind, 'video');
  assert.equal(videoItem.extension, 'MP4');
  assert.equal(videoItem.previewUrl, '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fdepth-clip.mp4');
  assert.equal(videoItem.duration, '0:24');
  assert.equal(videoItem.metadata?.prompt, '深景运动渲染');
  assert.equal(videoItem.metadata?.summary, undefined);

  const textItem = createConversationItem(
    {
      id: 'node-txt-1',
      name: '画布笔记',
      materialType: 'text',
      content: '正文预览段落',
    },
    'canvas',
  );
  assert.equal(textItem.kind, 'document');
  assert.equal(textItem.extension, 'MD');
  assert.equal(textItem.metadata?.textPreview, '正文预览段落');

  const bundleAsset = createConversationItem(
    {
      id: 'ast-pack',
      name: '角色资料包',
      type: 'character',
    },
    'asset',
  );
  assert.equal(bundleAsset.sourcePlugin, 'omnimux-assets');
  assert.equal(bundleAsset.kind, 'asset');

  const compItem = createConversationItem(
    {
      id: 'comp-1',
      name: '最终混剪',
      type: 'video_composition',
      previewUrl: '/api/local-file?path=%2Ftmp%2Fout.mp4',
    },
    'canvas',
  );
  assert.equal(compItem.kind, 'video');
  assert.equal(compItem.extension, 'MP4');
  assert.equal(compItem.previewUrl, '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fout.mp4');
});
