import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PINNED_VIDEO_TOOLS,
  MAX_PINNED_VIDEO_TOOLS,
  VIDEO_TOOL_REGISTRY,
  getPinnableVideoTools,
  getVideoToolDef,
  isKnownVideoToolId,
} from './registry.ts';
import zhDict from '../../canvas/i18n/dict.zh.ts';
import enDict from '../../canvas/i18n/dict.en.ts';
import {
  VIDEO_TOOLBAR_PREFS_STORAGE_KEY,
  addPinnedTool,
  loadPinnedVideoTools,
  movePinnedTool,
  normalizePinnedVideoTools,
  parseVideoToolbarPrefs,
  partitionVideoToolsByPrefs,
  removePinnedTool,
  replacePinnedTool,
  savePinnedVideoTools,
  serializeVideoToolbarPrefs,
} from './preferences.ts';
import {
  VIDEO_LINEAGE_ORIGINS,
  isVideoDerivedLineageTarget,
  isVideoLineageOrigin,
} from './lineageOrigins.ts';
import {
  buildLineageEdge,
  estimateDownstreamHeight,
  findNextDownstreamSlot,
  sanitizeVideoToolLabel,
} from '../../canvas/editor/utils/videoToolDownstreamPlanner.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '../../..');

test('registry exposes 5 default pinnable video tools and known lookup helpers', () => {
  assert.equal(DEFAULT_PINNED_VIDEO_TOOLS.length, MAX_PINNED_VIDEO_TOOLS);
  for (const id of DEFAULT_PINNED_VIDEO_TOOLS) {
    assert.equal(isKnownVideoToolId(id), true);
    assert.equal(getVideoToolDef(id)?.pinnable, true);
  }
  assert.equal(isKnownVideoToolId('nonexistent-tool'), false);
  assert.ok(getPinnableVideoTools().length >= DEFAULT_PINNED_VIDEO_TOOLS.length);
  assert.ok(VIDEO_TOOL_REGISTRY.every((def) => def.labelKey.length > 0 && def.iconKey.length > 0));
});

test('preferences parse, normalize, reorder, add/remove, replace, and fall back safely', () => {
  // Corrupted or wrong-version JSON always falls back to defaults.
  assert.deepEqual(parseVideoToolbarPrefs(''), [...DEFAULT_PINNED_VIDEO_TOOLS]);
  assert.deepEqual(parseVideoToolbarPrefs('{bad'), [...DEFAULT_PINNED_VIDEO_TOOLS]);
  assert.deepEqual(parseVideoToolbarPrefs(JSON.stringify({ version: 99, pinned: ['depth-video'] })), [...DEFAULT_PINNED_VIDEO_TOOLS]);
  assert.deepEqual(normalizePinnedVideoTools(['unknown', 'depth-video', 'depth-video']), ['depth-video']);
  assert.deepEqual(normalizePinnedVideoTools([]), [...DEFAULT_PINNED_VIDEO_TOOLS]);

  // Reorder / move.
  const reordered = movePinnedTool(['deconstruct-video', 'storyboard-video', 'extract-audio'], 2, 0);
  assert.deepEqual(reordered, ['extract-audio', 'deconstruct-video', 'storyboard-video']);

  // Remove / add / replace swap.
  const removed = removePinnedTool(DEFAULT_PINNED_VIDEO_TOOLS, 'storyboard-video');
  assert.equal(removed.length, 4);
  const added = addPinnedTool(removed, 'storyboard-video');
  assert.equal(added.length, 5);
  assert.deepEqual(addPinnedTool(added, 'storyboard-video'), added);
  const swapped = replacePinnedTool(['deconstruct-video', 'storyboard-video', 'extract-audio'], 0, 'extract-audio');
  assert.deepEqual(swapped, ['extract-audio', 'storyboard-video', 'deconstruct-video']);

  // Storage round-trip.
  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => { mem.set(k, v); },
  };
  savePinnedVideoTools(['capture-frame', 'depth-video'], storage);
  assert.equal(mem.has(VIDEO_TOOLBAR_PREFS_STORAGE_KEY), true);
  assert.deepEqual(loadPinnedVideoTools(storage), ['capture-frame', 'depth-video']);
  assert.deepEqual(parseVideoToolbarPrefs(serializeVideoToolbarPrefs(['depth-video'])), ['depth-video']);

  const part = partitionVideoToolsByPrefs(['depth-video', 'capture-frame'], ['deconstruct-video', 'depth-video', 'capture-frame', 'extract-audio']);
  assert.deepEqual(part.pinned, ['depth-video', 'capture-frame']);
  assert.deepEqual(part.more, ['deconstruct-video', 'extract-audio']);
});

test('lineageOrigins covers all local video-derived node origins', () => {
  for (const origin of VIDEO_LINEAGE_ORIGINS) {
    assert.equal(isVideoLineageOrigin(origin), true);
  }
  assert.equal(isVideoLineageOrigin('ordinary_import'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_frame_capture', materialType: 'image' }, 'image'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_frame_capture', materialType: 'image' }, 'video'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_depth', materialType: 'video' }, 'video'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_trim', materialType: 'video' }, 'video'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_trim', materialType: 'image' }, 'image'), false);
  assert.equal(isVideoDerivedLineageTarget('table', { origin: 'video_trim', materialType: 'video' }, 'video'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_crop', materialType: 'video' }, 'video'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_crop', materialType: 'image' }, 'image'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_remove_subtitle', materialType: 'video' }, 'video'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_remove_subtitle', materialType: 'image' }, 'image'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_separate_video', materialType: 'video' }, 'video'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_separate_video', materialType: 'audio' }, 'audio'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_separate_audio', materialType: 'audio' }, 'audio'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_separate_audio', materialType: 'video' }, 'video'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_reverse_prompt', materialType: 'text' }, 'text'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_reverse_prompt', materialType: 'text' }, 'video'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_creative_intro_frame', materialType: 'image' }, 'image'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_creative_intro_frame', materialType: 'image' }, 'video'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_retime', materialType: 'video' }, 'video'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_retime', materialType: 'image' }, 'image'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_scene_split', materialType: 'video' }, 'video'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_scene_split', materialType: 'image' }, 'image'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_transcribe', materialType: 'text' }, 'text'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_transcribe', materialType: 'video' }, 'video'), false);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_compare', materialType: 'video' }, 'video'), true);
  assert.equal(isVideoDerivedLineageTarget('material', { origin: 'video_compare', materialType: 'image' }, 'image'), false);
});

test('resolveSafeVideoSource checks http(s) before ?path= and validates workspaceId', async () => {
  const { resolveSafeVideoSource } = await import('../../workflow/media/resolveSafeVideoSource.ts');
  const fakeDeps = {
    store: {
      workspacesDir: '/tmp/ws-root',
      resolveProjectRoot: () => null,
    },
  };
  assert.equal(await resolveSafeVideoSource(fakeDeps, '../evil', '/tmp/a.mp4'), null);
  assert.equal(
    await resolveSafeVideoSource(fakeDeps, 'ws_ok', 'https://example.com/a.mp4?path=/etc/passwd'),
    'https://example.com/a.mp4?path=/etc/passwd',
  );
});

test('downstreamPlanner computes non-overlapping slots via canonical planner, heights, labels, and edges', () => {
  assert.equal(sanitizeVideoToolLabel('  hello\n\tworld  '), 'hello world');
  assert.equal(estimateDownstreamHeight(350, 16, 9), 197);
  assert.equal(estimateDownstreamHeight(350, 100, 1), 80);

  const first = findNextDownstreamSlot({
    sourceNodeId: 'v1',
    sourcePosition: { x: 100, y: 100 },
    sourceNodeWidth: 350,
    slotHeight: 200,
    currentNodes: [{ id: 'v1', position: { x: 100, y: 100 } }],
  });
  assert.deepEqual(first, { x: 570, y: 100 });

  const second = findNextDownstreamSlot({
    sourceNodeId: 'v1',
    sourcePosition: { x: 100, y: 100 },
    sourceNodeWidth: 350,
    slotHeight: 200,
    currentNodes: [
      { id: 'v1', position: { x: 100, y: 100 } },
      { id: 'd1', position: { x: 570, y: 100 } },
    ],
  });
  assert.equal(second.x, 570);
  assert.ok(second.y >= 340);

  const thirdWithExtra = findNextDownstreamSlot({
    sourceNodeId: 'v1',
    sourcePosition: { x: 100, y: 100 },
    sourceNodeWidth: 350,
    slotHeight: 200,
    currentNodes: [{ id: 'v1', position: { x: 100, y: 100 } }],
    occupiedExtra: [first],
  });
  assert.equal(thirdWithExtra.x, 570);
  assert.ok(thirdWithExtra.y >= 340);

  assert.deepEqual(buildLineageEdge('v1', 'd1'), {
    id: 'edge_v1_d1',
    source: 'v1',
    target: 'd1',
    sourceHandle: 'out',
    targetHandle: 'in',
  });
});

test('FloatingTopPill cascading submenu, videoTools.css tokens, and i18n parity contract', () => {
  const pillSrc = readFileSync(join(pluginRoot, 'src/canvas/editor/components/FloatingTopPill.tsx'), 'utf8');
  const cssSrc = readFileSync(join(pluginRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
  const injectSrc = readFileSync(join(pluginRoot, 'src/canvas/injectStyles.ts'), 'utf8');

  assert.match(pillSrc, /subItems\?: FloatingPillMenuItem\[\]/);
  assert.match(pillSrc, /dividerBefore\?: boolean/);
  assert.match(pillSrc, /data-pill-action-submenu/);
  assert.match(pillSrc, /ArrowRight/);
  assert.match(pillSrc, /ArrowLeft/);

  assert.match(injectSrc, /videoTools\.css/);
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(cssSrc, /rgba?\(/i);
  assert.doesNotMatch(cssSrc, /backdrop-filter/i);
  assert.doesNotMatch(cssSrc, /transition:\s*all\b/i);

  const keys = [
    'extractAudio.running',
    'videoTools.common.close',
    'videoTools.common.cancel',
    'videoTools.preview.title',
    'videoTools.customize.entry',
    'videoTools.customize.title',
    'videoTools.customize.desc',
    'videoTools.customize.pinnedLabel',
    'videoTools.customize.availableLabel',
    'videoTools.customize.emptySlot',
    'videoTools.customize.allPinned',
    'videoTools.customize.moveUp',
    'videoTools.customize.moveDown',
    'videoTools.customize.remove',
    'videoTools.customize.reset',
    'videoTools.customize.save',
  ];
  const zhMap = new Map(Object.entries(zhDict));
  const enMap = new Map(Object.entries(enDict));
  for (const key of keys) {
    assert.ok(zhMap.has(key), `missing zh key ${key}`);
    assert.ok(enMap.has(key), `missing en key ${key}`);
    assert.equal(zhMap.get(key).includes('·'), false, `zh key ${key} contains middot`);
    assert.equal(enMap.get(key).includes('·'), false, `en key ${key} contains middot`);
  }
});
