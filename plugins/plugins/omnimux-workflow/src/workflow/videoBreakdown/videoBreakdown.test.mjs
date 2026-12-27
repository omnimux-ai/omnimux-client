import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  VIDEO_BREAKDOWN_SCHEMA,
  buildBreakdownColumns,
  buildVideoBreakdownInput,
  formatBreakdownShotCell,
  normalizeBreakdownDimensions,
  normalizeVideoBreakdownShots,
} from '../../shared/videoTools/breakdownContract.ts';
import { parseBreakdownVideoRequest } from './schema.ts';
import { createVideoBreakdownRoutes } from '../routes/videoBreakdownRoutes.ts';

function makeLocalReq(body, extra = {}) {
  return {
    body,
    origin: 'http://127.0.0.1:3000',
    referer: 'http://127.0.0.1:3000/',
    host: '127.0.0.1:3000',
    ...extra,
  };
}

function makeFakeStore(root, nodes = []) {
  return {
    workspacesDir: root,
    get: (id) => {
      if (id !== 'ws_brk') {
        const err = new Error('missing');
        err.code = 'workspace-not-found';
        throw err;
      }
      return { id, nodes, edges: [] };
    },
    save: (id, snapshot) => snapshot,
    resolveProjectRoot: () => null,
  };
}

function makeCatalogSeam(modelId = 'video-analyze-test') {
  return {
    list: () => ({
      defaults: { analysis: modelId },
      text: [
        {
          id: modelId,
          selectable: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text', 'video'] },
        },
      ],
    }),
  };
}

test('breakdownContract normalizes dimensions, columns, prompt summaries, and cells without middot', () => {
  assert.equal(VIDEO_BREAKDOWN_SCHEMA.additionalProperties, false);
  assert.deepEqual(normalizeBreakdownDimensions(['music', 'shots', 'music']), ['shots', 'music']);
  assert.deepEqual(normalizeBreakdownDimensions([]), []);
  assert.deepEqual(normalizeBreakdownDimensions(['invalid']), []);

  assert.equal(buildBreakdownColumns(['shots']).length, 5);
  assert.equal(buildBreakdownColumns(['motion']).length, 4);
  assert.equal(buildBreakdownColumns(['shots', 'motion', 'music']).length, 7);

  const promptNoAudio = buildVideoBreakdownInput({
    title: '街景测试',
    dimensions: ['shots', 'music'],
    scenes: [{ start: 0, end: 2.5, transition: 'cut' }],
    audio: { hasAudio: false },
  });
  assert.match(promptNoAudio, /未检测到音轨/);
  assert.match(promptNoAudio, /\[cut\]/);

  const shots = normalizeVideoBreakdownShots({
    shots: [
      {
        time_range: '00:00 - 00:03',
        shot_type: '近景',
        visual_description: '人物走入画面 · 暖光',
        key_action: '抬头看天',
        transition: '硬切',
        camera_motion: '缓慢前推',
        motion_pace: '平稳',
        audio_cues: '',
        music_mood: '轻快',
        dialogue: '',
      },
    ],
  });
  assert.equal(shots.length, 1);
  assert.equal(shots[0].visualDescription.includes('·'), false);
  assert.equal(formatBreakdownShotCell('music', shots[0], { hasAudio: false }), '未检测到音轨');
  assert.match(formatBreakdownShotCell('shotTransition', shots[0]), /近景；硬切/);
});

test('parseBreakdownVideoRequest validates required dimensions, blob rejection, and targetNodeId', () => {
  const ok = parseBreakdownVideoRequest({
    nodeId: 'v1',
    videoPath: 'clip.mp4',
    dimensions: ['music', 'shots'],
    title: '  Demo\nClip ',
    targetNodeId: ' tbl_1 ',
    locale: 'en',
  });
  assert.deepEqual(ok.dimensions, ['shots', 'music']);
  assert.equal(ok.targetNodeId, 'tbl_1');
  assert.equal(ok.locale, 'en');

  for (const bad of [
    null,
    { nodeId: 'v1', videoPath: 'clip.mp4', dimensions: [] },
    { nodeId: 'v1', videoPath: 'clip.mp4', dimensions: ['bogus'] },
    { nodeId: 'v1', videoPath: 'blob:http://127.0.0.1/x', dimensions: ['shots'] },
  ]) {
    assert.throws(() => parseBreakdownVideoRequest(bad));
  }
});

test('breakdown-video enforces security, targetNodeId conflict, stale input, dynamic columns, and no-audio honesty', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wf-vbrk-')));
  const wsDir = join(root, 'ws_brk');
  const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), 'wf-vbrk-out-')));
  try {
    mkdirSync(wsDir, { recursive: true });
    const src = join(wsDir, 'clip.mp4');
    writeFileSync(src, 'video-v1');
    const outsideSrc = join(outsideDir, 'secret.mp4');
    writeFileSync(outsideSrc, 'secret');
    const linkInside = join(wsDir, 'escape.mp4');
    symlinkSync(outsideSrc, linkInside);

    const baseRoutes = createVideoBreakdownRoutes({ store: makeFakeStore(root) });

    assert.equal((await baseRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_brk/breakdown-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, dimensions: ['shots'] }, { secFetchSite: 'cross-site' }),
    )).status, 403);

    assert.equal((await baseRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_brk/breakdown-video',
      makeLocalReq({ nodeId: 'v1', videoPath: outsideSrc, dimensions: ['shots'] }),
    )).status, 400);

    assert.equal((await baseRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_brk/breakdown-video',
      makeLocalReq({ nodeId: 'v1', videoPath: linkInside, dimensions: ['shots'] }),
    )).status, 400);

    assert.equal((await baseRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_brk/breakdown-video',
      makeLocalReq({ nodeId: 'v1', videoPath: 'http://intranet/a.mp4', dimensions: ['shots'] }),
    )).status, 400);

    // targetNodeId occupied by non-table node -> 400.
    const conflictRoutes = createVideoBreakdownRoutes({
      store: makeFakeStore(root, [{ id: 'occ_1', type: 'material', data: { materialType: 'image' } }]),
    });
    assert.equal((await conflictRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_brk/breakdown-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, dimensions: ['shots'], targetNodeId: 'occ_1' }),
    )).status, 400);

    const catalog = makeCatalogSeam();
    const staleRoutes = createVideoBreakdownRoutes({
      store: makeFakeStore(root),
      getSeam: (name) => {
        if (name === 'modelCatalog') return catalog;
        if (name === 'headlessSkill') {
          return {
            run: async () => {
              writeFileSync(src, 'video-v2-changed');
              return { mode: 'live', data: { shots: [{ time_range: '00:00-00:02', shot_type: '中景', visual_description: 'test', key_action: '', transition: '', camera_motion: '', motion_pace: '', audio_cues: '', music_mood: '', dialogue: '' }] } };
            },
          };
        }
        return undefined;
      },
    });
    assert.equal((await staleRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_brk/breakdown-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, dimensions: ['shots'] }),
    )).status, 409);

    const emptyShotsRoutes = createVideoBreakdownRoutes({
      store: makeFakeStore(root),
      getSeam: (name) => {
        if (name === 'modelCatalog') return catalog;
        if (name === 'headlessSkill') return { run: async () => ({ mode: 'live', data: { shots: [] } }) };
        return undefined;
      },
    });
    const emptyRes = await emptyShotsRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_brk/breakdown-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, dimensions: ['shots'] }),
    );
    assert.equal(emptyRes.status, 502);
    assert.equal(emptyRes.body.error, 'shots-empty');
    assert.equal(existsSync(join(wsDir, '.omnimux', 'media', 'breakdown')), true);
    // Staging dir for the failed run must have been removed.
    const brkDirs = await import('node:fs/promises').then((m) => m.readdir(join(wsDir, '.omnimux', 'media', 'breakdown')));
    assert.equal(brkDirs.length, 0);

    // Happy path with motion + music and hasAudio: false.
    const calledCaps = [];
    const okRoutes = createVideoBreakdownRoutes({
      store: makeFakeStore(root, [{ id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video', nodeWidth: 350 } }]),
      getSeam: (name) => {
        if (name === 'modelCatalog') return catalog;
        if (name === 'videoProcess') {
          return {
            execute: async (args) => {
              calledCaps.push(args.capability);
              if (args.capability === 'video_scene_detect') {
                return { result: { scenes: [{ start: 0, end: 2.0, transition: 'cut' }] }, files: [] };
              }
              if (args.capability === 'video_forensics') {
                return { result: { shots: [{ durationSeconds: 2.0 }] } };
              }
              if (args.capability === 'audio_analyze') {
                return { result: { hasAudio: false } };
              }
              return {};
            },
          };
        }
        if (name === 'headlessSkill') {
          return {
            run: async (req) => {
              assert.match(req.input, /未检测到音轨/);
              assert.equal(req.skillName, 'workflow-video-deconstruct');
              return {
                mode: 'live',
                model: '  ',
                data: {
                  shots: [
                    {
                      time_range: '00:00 - 00:02',
                      shot_type: '中景',
                      visual_description: '测试画面',
                      key_action: '缓慢移动',
                      transition: '硬切',
                      camera_motion: '平稳右摇',
                      motion_pace: '舒缓',
                      audio_cues: '',
                      music_mood: '',
                      dialogue: '',
                    },
                  ],
                },
              };
            },
          };
        }
        return undefined;
      },
    });
    const okRes = await okRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_brk/breakdown-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, dimensions: ['motion', 'music'], title: '拉片测试', targetNodeId: 'tbl_custom' }),
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.data.tableId, 'tbl_custom');
    assert.equal(okRes.body.data.columnCount, 5); // 镜头/分镜画面/时间码/运镜与动态/台词与音乐
    assert.equal(okRes.body.data.hasAudio, false);
    assert.equal(okRes.body.data.model, 'video-analyze-test');
    assert.ok(calledCaps.includes('video_scene_detect'));
    assert.ok(calledCaps.includes('video_forensics'));
    assert.ok(calledCaps.includes('audio_analyze'));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});
