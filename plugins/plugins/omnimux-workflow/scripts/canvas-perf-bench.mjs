#!/usr/bin/env node
/**
 * Real-Chrome performance benchmark for the omnimux-workflow canvas island.
 *
 * Mounts the built production bundle (`lib/canvas.js`) in real headless/headed
 * Chrome with local HTTP Range-206 synthetic media (JPEG/MP4/WAV generated in
 * os.tmpdir via ffmpeg and cleaned up on exit) and measures:
 *   - 3 workloads: W1 screenshot-20 (28% overview), W2 project-60, W3 stress-150
 *   - 5 gestures:  G1 pan-overview, G2 pan-crossing, G3 zoom-sweep, G4 node-drag, G5 hover-sweep
 *   - Metrics:     rAF FPS + P50/P95/P99/Max frame times, dropped (>20.0ms) & severe (>33.3ms)%,
 *                  LoAF (>50ms) count & TBT, CDP Script/RecalcStyle/Layout/Task deltas,
 *                  and MutationObserver node/header DOM churn during gestures.
 *
 * Usage:
 *   node scripts/canvas-perf-bench.mjs [--workloads w1,w2,w3] [--out /tmp/t0.json] [--baseline /tmp/t0.json] [--headed]
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, openSync, readSync, closeSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');
const REPO_ROOT = resolve(PKG_ROOT, '../../..');
const BUNDLE_PATH = join(PKG_ROOT, 'lib', 'canvas.js');

if (!existsSync(BUNDLE_PATH)) {
  console.error(`Missing built canvas bundle at ${BUNDLE_PATH}. Run "npm run build" first.`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// CLI options
// ---------------------------------------------------------------------------

function readFlag(name) {
  const idx = process.argv.indexOf(name);
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined;
  return process.argv[idx + 1];
}

const workloadsArg = readFlag('--workloads') || 'w1,w2,w3';
const selectedWorkloads = new Set(
  workloadsArg.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
);
const outPath = readFlag('--out');
const baselinePath = readFlag('--baseline');
const headed = process.argv.includes('--headed');

// ---------------------------------------------------------------------------
// Dependency & binary resolution (fail loudly if unavailable)
// ---------------------------------------------------------------------------

async function loadPlaywrightCore() {
  const candidates = [
    () => createRequire(join(PKG_ROOT, 'package.json')).resolve('playwright-core'),
    () => createRequire(join(REPO_ROOT, 'plugins/plugins/omnimux-browser/package.json')).resolve('playwright-core'),
  ];
  for (const probe of candidates) {
    try {
      const resolved = probe();
      if (resolved && existsSync(resolved)) {
        return await import(pathToFileURL(resolved).href);
      }
    } catch (err) {
      void err; // try next resolution path
    }
  }
  const pnpmDir = join(REPO_ROOT, 'node_modules', '.pnpm');
  if (existsSync(pnpmDir)) {
    const match = readdirSync(pnpmDir).find((entry) => entry.startsWith('playwright-core@'));
    if (match) {
      const entry = join(pnpmDir, match, 'node_modules', 'playwright-core', 'index.mjs');
      if (existsSync(entry)) return await import(pathToFileURL(entry).href);
    }
  }
  throw new Error('playwright-core not found in workspace dependencies.');
}

function findChromeBinary() {
  const explicit = process.env.CHROME_PATH;
  if (explicit && existsSync(explicit)) return explicit;
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(macChrome)) return macChrome;
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (existsSync(cache)) {
    for (const entry of readdirSync(cache).sort().reverse()) {
      if (!entry.startsWith('chromium-')) continue;
      const app = join(cache, entry, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
      if (existsSync(app)) return app;
      const shell = join(cache, entry, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell');
      if (existsSync(shell)) return shell;
    }
  }
  for (const candidate of [
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('No Chrome/Chromium executable found. Set CHROME_PATH or install Google Chrome.');
}

function findFfmpeg() {
  const local = join(homedir(), '.local', 'bin', 'ffmpeg');
  if (existsSync(local)) return local;
  try {
    const found = execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim();
    if (found) return found;
  } catch (err) {
    void err; // fallback check exhausted below
  }
  throw new Error('ffmpeg binary not found; required to synthesize temporary media fixtures.');
}

// ---------------------------------------------------------------------------
// Synthetic media fixtures (written only to os.tmpdir(), deleted in finally)
// ---------------------------------------------------------------------------

function createMediaFixtures(dir, ffmpegPath) {
  const imagePath = join(dir, 'sample-1080x1920.jpg');
  const videoPath = join(dir, 'sample-720x1280.mp4');
  const audioPath = join(dir, 'sample-bgm.wav');

  execFileSync(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:duration=0.1',
    '-frames:v', '1', '-q:v', '4', imagePath,
  ]);
  execFileSync(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', videoPath,
  ]);
  execFileSync(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-ar', '44100', '-ac', '2', audioPath,
  ]);

  return {
    '/bench-media/sample-1080x1920.jpg': { path: imagePath, type: 'image/jpeg', size: statSync(imagePath).size },
    '/bench-media/sample-720x1280.mp4': { path: videoPath, type: 'video/mp4', size: statSync(videoPath).size },
    '/bench-media/sample-bgm.wav': { path: audioPath, type: 'audio/wav', size: statSync(audioPath).size },
  };
}

// ---------------------------------------------------------------------------
// Catalog & Workload Graph Builders
// ---------------------------------------------------------------------------

const BENCH_CATALOG = {
  source: 'static-stub',
  fingerprint: 'bench-v1',
  defaults: {
    text: 'gemini-3.7-flash',
    image: 'mock-img-fast',
    video: 'mock-video-720p',
    audio: 'mock-tts-standard',
  },
  text: [{ id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash' }],
  image: [{ id: 'mock-img-fast', label: 'Mock Image Fast' }],
  video: [{ id: 'mock-video-720p', label: 'Mock Video 720p' }],
  audio: [{ id: 'mock-tts-standard', label: 'Mock TTS Standard' }],
  models: [
    {
      id: 'gemini-3.7-flash',
      label: 'Gemini 3.7 Flash',
      operations: [{
        id: 'chat',
        label: '对话',
        listed: true,
        output: { type: 'text' },
        inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1 }],
      }],
    },
    {
      id: 'mock-img-fast',
      label: 'Mock Image Fast',
      operations: [{
        id: 'image_to_image',
        label: '参考图',
        listed: true,
        output: { type: 'image' },
        inputs: [
          { slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1 },
          { slot: 'reference_image', type: 'image', role: 'reference', min: 0, max: null },
        ],
      }],
    },
    {
      id: 'mock-video-720p',
      label: 'Mock Video 720p',
      operations: [{
        id: 'first_last_frame',
        label: '首尾帧',
        listed: true,
        output: { type: 'video' },
        inputs: [
          { slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1 },
          { slot: 'first_frame', type: 'image', role: 'reference', min: 0, max: 1 },
          { slot: 'last_frame', type: 'image', role: 'reference', min: 0, max: 1 },
        ],
      }],
    },
    {
      id: 'mock-tts-standard',
      label: 'Mock TTS Standard',
      operations: [{
        id: 'text_to_speech',
        label: '语音合成',
        listed: true,
        output: { type: 'audio' },
        inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1 }],
      }],
    },
  ],
};

function buildWorkloadGraph(spec) {
  const { id, counts, cols, groups: groupCount } = spec;
  const sequence = [];
  for (let i = 0; i < counts.image; i++) sequence.push('image');
  for (let i = 0; i < counts.video; i++) sequence.push('video');
  for (let i = 0; i < counts.audio; i++) sequence.push('audio');
  for (let i = 0; i < counts.text; i++) sequence.push('text');
  for (let i = 0; i < counts.table; i++) sequence.push('table');

  // Interleave types deterministically so overview viewport contains mixed media like screenshot
  const mixed = [];
  const buckets = {
    image: sequence.filter((t) => t === 'image'),
    video: sequence.filter((t) => t === 'video'),
    audio: sequence.filter((t) => t === 'audio'),
    text: sequence.filter((t) => t === 'text'),
    table: sequence.filter((t) => t === 'table'),
  };
  const order = ['image', 'video', 'text', 'image', 'video', 'table', 'audio'];
  while (mixed.length < sequence.length) {
    let added = false;
    for (const kind of order) {
      if (buckets[kind].length > 0) {
        mixed.push(buckets[kind].pop());
        added = true;
      }
    }
    if (!added) break;
  }

  const nodes = [];
  const edges = [];
  const xStep = 420;
  const yStep = 560;
  const groupIds = [];

  for (let g = 0; g < groupCount; g++) {
    const gid = `g_${id}_${g}`;
    groupIds.push(gid);
    nodes.push({
      id: gid,
      type: 'group',
      position: { x: g * 1350 - 32, y: -60 },
      width: 1260,
      height: 1740,
      style: { width: 1260, height: 1740, zIndex: 0 },
      data: {
        title: `分组镜头-${g + 1}`,
        color: '',
        isCollapsed: false,
        expandedBounds: { width: 1260, height: 1740 },
        minWidth: 260,
        minHeight: 120,
        padding: 32,
        nodeIds: [],
      },
    });
  }

  const regularIds = [];
  mixed.forEach((kind, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const nodeId = `n_${id}_${idx}`;
    regularIds.push(nodeId);

    let parentId;
    let pos = { x: col * xStep, y: row * yStep };
    if (groupCount > 0 && idx < groupCount * 9) {
      const gIdx = Math.floor(idx / 9);
      const localIdx = idx % 9;
      const gCol = localIdx % 3;
      const gRow = Math.floor(localIdx / 3);
      parentId = groupIds[gIdx];
      pos = { x: 32 + gCol * xStep, y: 32 + gRow * yStep };
    }

    if (kind === 'table') {
      nodes.push({
        id: nodeId,
        type: 'table',
        ...(parentId ? { parentId } : {}),
        position: pos,
        width: 380,
        height: 280,
        data: {
          label: `分镜脚本表 #${idx + 1}`,
          title: `分镜脚本表 #${idx + 1}`,
          tableId: `tbl_${id}_${idx}`,
          rowCount: 12,
          columnCount: 2,
          previewRows: ['0-5s Hook 俯拍硬拉动作', '5-13s 双人器械核心发力', '13-20s 顶峰收缩慢镜头'],
          status: 'ready',
        },
      });
      return;
    }

    const baseData = {
      label: kind === 'image' ? `分镜关键帧 #${idx + 1}`
        : kind === 'video' ? `视频合成成片 #${idx + 1}`
          : kind === 'audio' ? `卡点电音 BGM #${idx + 1}`
            : `爆款解构文案 #${idx + 1}`,
      materialType: kind,
      nodeKind: 'generate',
      nodeWidth: kind === 'audio' ? 360 : 320,
      status: 'ready',
      executionStatus: 'completed',
      params: { model: BENCH_CATALOG.defaults[kind] },
    };

    if (kind === 'image') {
      const url = `/bench-media/sample-1080x1920.jpg?n=${idx}`;
      baseData.selectedTool = 'image-to-image';
      baseData.nodeHeight = 569;
      baseData.mediaUrl = url;
      baseData.mediaAssets = [{ type: 'image', url }];
    } else if (kind === 'video') {
      const url = `/bench-media/sample-720x1280.mp4?n=${idx}`;
      baseData.selectedTool = 'video-generation';
      baseData.nodeHeight = 569;
      baseData.mediaUrl = url;
      baseData.mediaAssets = [{ type: 'video', url }];
    } else if (kind === 'audio') {
      const url = `/bench-media/sample-bgm.wav?n=${idx}`;
      baseData.selectedTool = 'text-to-audio';
      baseData.nodeHeight = 148;
      baseData.mediaUrl = url;
      baseData.mediaAssets = [{ type: 'audio', url }];
    } else if (kind === 'text') {
      baseData.selectedTool = 'text-to-text';
      baseData.nodeHeight = 240;
      baseData.content = `【镜头 ${idx + 1}】0-5s 黄金钩子：特写展示肩背线条与训练发力过程，配节奏感鼓点切镜。`;
    }

    nodes.push({
      id: nodeId,
      type: 'material',
      ...(parentId ? { parentId } : {}),
      position: pos,
      width: baseData.nodeWidth,
      height: baseData.nodeHeight,
      data: baseData,
    });
  });

  if (groupCount > 0) {
    for (const gNode of nodes) {
      if (gNode.type === 'group') {
        gNode.data.nodeIds = nodes.filter((n) => n.parentId === gNode.id).map((n) => n.id);
      }
    }
  }

  for (let i = 0; i < Math.min(spec.edges, regularIds.length - 1); i++) {
    const source = regularIds[i];
    const target = regularIds[(i + 1) % regularIds.length];
    if (source !== target) {
      edges.push({
        id: `e_${id}_${i}`,
        source,
        target,
        type: 'animated',
      });
    }
  }
  // Extra fan-out edges if spec.edges > regularIds.length - 1
  for (let i = regularIds.length - 1; edges.length < spec.edges && i < spec.edges * 2; i++) {
    const sIdx = i % Math.max(1, regularIds.length - 2);
    const tIdx = Math.min(regularIds.length - 1, sIdx + 2);
    if (sIdx !== tIdx) {
      edges.push({
        id: `e_${id}_x_${i}`,
        source: regularIds[sIdx],
        target: regularIds[tIdx],
        type: 'animated',
      });
    }
  }

  return { nodes, edges };
}

const WORKLOAD_SPECS = [
  {
    id: 'w1',
    name: 'W1: screenshot-20',
    counts: { image: 8, video: 6, audio: 1, text: 3, table: 2 },
    cols: 5,
    groups: 0,
    edges: 20,
    overviewZoom: 28,
  },
  {
    id: 'w2',
    name: 'W2: project-60',
    counts: { image: 24, video: 16, audio: 4, text: 10, table: 6 },
    cols: 10,
    groups: 3,
    edges: 75,
    overviewZoom: 28,
  },
  {
    id: 'w3',
    name: 'W3: stress-150',
    counts: { image: 60, video: 30, audio: 10, text: 35, table: 15 },
    cols: 15,
    groups: 6,
    edges: 200,
    overviewZoom: 25,
  },
];

// ---------------------------------------------------------------------------
// Local HTTP server with Range 206 media streaming
// ---------------------------------------------------------------------------

function serveMediaRange(req, res, fileInfo) {
  const range = req.headers.range;
  const total = fileInfo.size;
  if (!range) {
    res.writeHead(200, {
      'content-type': fileInfo.type,
      'content-length': total,
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=3600',
    });
    res.end(readFileSync(fileInfo.path));
    return;
  }
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  if (!match) {
    res.writeHead(416, { 'content-range': `bytes */${total}` });
    res.end();
    return;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
  if (start >= total || end < start) {
    res.writeHead(416, { 'content-range': `bytes */${total}` });
    res.end();
    return;
  }
  const length = end - start + 1;
  const buf = Buffer.alloc(length);
  const fd = openSync(fileInfo.path, 'r');
  try {
    readSync(fd, buf, 0, length, start);
  } finally {
    closeSync(fd);
  }
  res.writeHead(206, {
    'content-type': fileInfo.type,
    'content-length': length,
    'content-range': `bytes ${start}-${end}/${total}`,
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=3600',
  });
  res.end(buf);
}

function startBenchServer(bundleCode, mediaFixtures, workspaces) {
  const stats = { putCalls: 0, versionCalls: 0 };

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    if (pathname === '/') {
      const wsId = reqUrl.searchParams.get('ws') || 'w1';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(`<!doctype html>
<html lang="zh">
<head>
  <meta charset="utf-8" />
  <title>omnimux canvas perf bench (${wsId})</title>
  <style>
    html, body, #root { width: 100%; height: 100%; margin: 0; overflow: hidden; background: #141416; }
  </style>
</head>
<body data-ds-dark-theme="">
  <div id="root"></div>
  <script src="/omnimux-workflow/canvas.js"></script>
  <script>
    window.__omnimuxWorkflowCanvas.mountCanvas(document.getElementById('root'), {
      workspaceId: ${JSON.stringify(wsId)},
      locale: 'zh',
    });
  </script>
</body>
</html>`);
      return;
    }

    if (pathname === '/omnimux-workflow/canvas.js') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(bundleCode);
      return;
    }

    const mediaFile = mediaFixtures[pathname];
    if (mediaFile) {
      serveMediaRange(req, res, mediaFile);
      return;
    }

    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };

    if (pathname === '/omnimux-workflow/api/capabilities') {
      json(200, BENCH_CATALOG);
      return;
    }
    if (pathname === '/omnimux-workflow/api/generation-preferences') {
      json(200, { lastModelByType: {} });
      return;
    }
    if (pathname === '/omnimux-workflow/api/templates') {
      json(200, { templates: [] });
      return;
    }

    const wsMatch = /^\/omnimux-workflow\/api\/workspaces\/([^/]+)$/.exec(pathname);
    if (wsMatch) {
      const wsId = decodeURIComponent(wsMatch[1]);
      const ws = workspaces.get(wsId);
      if (!ws) {
        json(404, { error: 'workspace-not-found' });
        return;
      }
      if (req.method === 'GET') {
        json(200, { workspace: ws });
        return;
      }
      if (req.method === 'PUT') {
        stats.putCalls += 1;
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
          try {
            const payload = JSON.parse(raw || '{}');
            ws.version += 1;
            if (Array.isArray(payload.nodes)) ws.nodes = payload.nodes;
            if (Array.isArray(payload.edges)) ws.edges = payload.edges;
            ws.updatedAt = new Date().toISOString();
            json(200, { workspace: ws });
          } catch (err) {
            void err;
            json(400, { error: 'invalid-json' });
          }
        });
        return;
      }
    }

    const verMatch = /^\/omnimux-workflow\/api\/workspaces\/([^/]+)\/version$/.exec(pathname);
    if (verMatch) {
      stats.versionCalls += 1;
      const ws = workspaces.get(decodeURIComponent(verMatch[1]));
      json(200, { id: ws?.id ?? 'unknown', version: ws?.version ?? 1 });
      return;
    }

    const pagesMatch = /^\/omnimux-workflow\/api\/workspaces\/([^/]+)\/project-pages$/.exec(pathname);
    if (pagesMatch) {
      const wsId = decodeURIComponent(pagesMatch[1]);
      json(200, {
        projectId: 'proj_bench',
        projectTitle: 'Bench Project',
        activePageId: 'p1',
        pages: [{ id: 'p1', title: '创作画布', canvasWorkspaceId: wsId, createdAt: '2026-01-01T00:00:00.000Z' }],
      });
      return;
    }

    const tableMatch = /^\/omnimux-workflow\/api\/workspaces\/([^/]+)\/tables\/([^/]+)$/.exec(pathname);
    if (tableMatch) {
      const tableId = decodeURIComponent(tableMatch[2]);
      json(200, {
        table: {
          tablePath: `.omnimux/tables/${tableId}.htable`,
          contentRev: 1,
          document: {
            version: 1,
            contentRev: 1,
            title: '分镜脚本表',
            rowHeight: 'low',
            columns: [
              { id: 'c1', title: '分镜', type: 'text', visible: true, width: 120 },
              { id: 'c2', title: '画面描述', type: 'text', visible: true, width: 280 },
            ],
            rows: [
              { id: 'r1', cells: { c1: '镜头 1', c2: '0-5s Hook 俯拍硬拉动作' } },
              { id: 'r2', cells: { c1: '镜头 2', c2: '5-13s 双人器械核心发力' } },
              { id: 'r3', cells: { c1: '镜头 3', c2: '13-20s 顶峰收缩慢镜头' } },
            ],
          },
        },
      });
      return;
    }

    if (/^\/omnimux-workflow\/api\/workspaces\/[^/]+\/executions$/.test(pathname)) {
      json(200, { executions: [] });
      return;
    }

    if (pathname === '/omnimux-workflow/api/local-file/probe') {
      json(200, { items: [] });
      return;
    }

    json(200, { ok: true });
  });

  return new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveListen({ server, port: addr.port, stats });
    });
  });
}

// ---------------------------------------------------------------------------
// Measurement Helpers
// ---------------------------------------------------------------------------

function quantile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

function summarizeFrames(timestamps, loafEntries) {
  const deltas = [];
  for (let i = 1; i < timestamps.length; i++) {
    deltas.push(timestamps[i] - timestamps[i - 1]);
  }
  const sorted = [...deltas].sort((a, b) => a - b);
  const totalMs = deltas.reduce((acc, v) => acc + v, 0);
  const dropped = deltas.filter((d) => d > 20.0).length;
  const severe = deltas.filter((d) => d > 33.3).length;
  const loafDurations = loafEntries.map((e) => e.duration);
  const tbtMs = loafDurations.reduce((acc, d) => acc + Math.max(0, d - 50), 0);

  return {
    frameCount: deltas.length,
    avgFps: totalMs > 0 ? Number(((deltas.length * 1000) / totalMs).toFixed(1)) : 0,
    p50Ms: Number(quantile(sorted, 0.5).toFixed(2)),
    p95Ms: Number(quantile(sorted, 0.95).toFixed(2)),
    p99Ms: Number(quantile(sorted, 0.99).toFixed(2)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    droppedPct: deltas.length > 0 ? Number(((dropped * 100) / deltas.length).toFixed(1)) : 0,
    severeJankPct: deltas.length > 0 ? Number(((severe * 100) / deltas.length).toFixed(1)) : 0,
    loafCount: loafDurations.length,
    tbtMs: Number(tbtMs.toFixed(1)),
  };
}

function metricsMap(list) {
  const out = {};
  for (const m of list) out[m.name] = m.value;
  return out;
}

async function setZoomPercent(page, pct) {
  await page.locator('[data-testid="wf-zoom-trigger"]').click();
  const input = page.locator('[data-testid="wf-zoom-input"]');
  await input.waitFor({ state: 'visible', timeout: 5000 });
  await input.fill(String(pct));
  await input.press('Enter');
  await page.waitForTimeout(260);
}

async function setPointerMode(page, mode) {
  const current = await page.locator('.wf-canvas-editor').getAttribute('data-pointer-mode');
  if (current === mode) return;
  await page.locator('.wf-canvas-toolbar__mode-trigger').click();
  const option = page.locator(`.wf-canvas-toolbar__mode-option[data-mode="${mode}"]`);
  await option.waitFor({ state: 'visible', timeout: 3000 });
  await option.click();
  await page.waitForTimeout(60);
}

async function findEmptyPanePoint(page) {
  return page.evaluate(() => {
    const candidates = [
      [180, 180], [1260, 180], [1260, 720], [180, 720],
      [720, 140], [720, 760], [80, 450], [1360, 450],
      [420, 220], [1020, 220], [420, 680], [1020, 680],
    ];
    for (const [x, y] of candidates) {
      const el = document.elementFromPoint(x, y);
      if (el && el.closest('.react-flow__pane') && !el.closest('.react-flow__node, .wf-canvas-toolbar, .wf-header-controls, .wf-page-header-capsule')) {
        return { x, y, emptyPane: true };
      }
    }
    return { x: 720, y: 450, emptyPane: false };
  });
}

async function measureGesture(page, cdp, serverStats, fn) {
  const putBefore = serverStats.putCalls;
  await page.evaluate(() => {
    const timestamps = [];
    const loafs = [];
    let rafActive = true;
    let loafKind = 'none';

    const obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration > 50) loafs.push({ duration: entry.duration });
      }
    });
    try {
      obs.observe({ type: 'long-animation-frame', buffered: false });
      loafKind = 'long-animation-frame';
    } catch (err) {
      void err;
      try {
        obs.observe({ type: 'longtask', buffered: false });
        loafKind = 'longtask';
      } catch (err2) {
        void err2;
        loafKind = 'unsupported';
      }
    }

    const mutations = {
      attrMutations: 0,
      headerStyleMutations: 0,
      childListMutations: 0,
      addedNodes: 0,
      removedNodes: 0,
    };
    const nodesLayer = document.querySelector('.react-flow__nodes');
    const mutObs = nodesLayer
      ? new MutationObserver((records) => {
          for (const rec of records) {
            if (rec.type === 'attributes') {
              mutations.attrMutations += 1;
              if (rec.target instanceof Element && rec.target.classList.contains('wf-node-header')) {
                mutations.headerStyleMutations += 1;
              }
            } else if (rec.type === 'childList') {
              mutations.childListMutations += 1;
              mutations.addedNodes += rec.addedNodes.length;
              mutations.removedNodes += rec.removedNodes.length;
            }
          }
        })
      : null;
    if (mutObs && nodesLayer) {
      mutObs.observe(nodesLayer, { attributes: true, childList: true, subtree: true });
    }

    const tick = (now) => {
      timestamps.push(now);
      if (rafActive) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    window.__benchStop = () => {
      rafActive = false;
      obs.disconnect();
      mutObs?.disconnect();
      return { timestamps, loafs, loafKind, mutations };
    };
  });

  const cdpBefore = metricsMap((await cdp.send('Performance.getMetrics')).metrics);
  await fn();
  await page.waitForTimeout(50);
  const cdpAfter = metricsMap((await cdp.send('Performance.getMetrics')).metrics);
  const result = await page.evaluate(() => window.__benchStop());

  const frames = summarizeFrames(result.timestamps, result.loafs);
  const msDelta = (k) => Number((((cdpAfter[k] ?? 0) - (cdpBefore[k] ?? 0)) * 1000).toFixed(1));
  const countDelta = (k) => Math.round((cdpAfter[k] ?? 0) - (cdpBefore[k] ?? 0));

  return {
    ...frames,
    loafApi: result.loafKind,
    scriptMs: msDelta('ScriptDuration'),
    recalcStyleMs: msDelta('RecalcStyleDuration'),
    layoutMs: msDelta('LayoutDuration'),
    taskMs: msDelta('TaskDuration'),
    recalcStyleCount: countDelta('RecalcStyleCount'),
    layoutCount: countDelta('LayoutCount'),
    domNodesEnd: Math.round(cdpAfter.Nodes ?? 0),
    jsHeapMbEnd: Number(((cdpAfter.JSHeapUsedSize ?? 0) / (1024 * 1024)).toFixed(1)),
    mutations: result.mutations,
    putCalls: serverStats.putCalls - putBefore,
  };
}

// ---------------------------------------------------------------------------
// Gesture Runners
// ---------------------------------------------------------------------------

async function readViewportTransform(page) {
  return page.evaluate(() => {
    const vp = document.querySelector('.react-flow__viewport');
    const raw = vp instanceof HTMLElement ? vp.style.transform : '';
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(raw);
    return m
      ? { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) }
      : { x: 0, y: 0, zoom: 1 };
  });
}

async function runGesturesForWorkload(page, cdp, serverStats, spec) {
  const results = {};

  // G1: pan-overview at ~28% zoom
  await setZoomPercent(page, spec.overviewZoom);
  await setPointerMode(page, 'pan');
  {
    const startPt = await findEmptyPanePoint(page);
    const btn = startPt.emptyPane ? 'left' : 'middle';
    const beforePan = await readViewportTransform(page);
    let maxPanDeltaPx = 0;
    const m = await measureGesture(page, cdp, serverStats, async () => {
      const cx = Math.min(1100, Math.max(340, startPt.x));
      const cy = Math.min(620, Math.max(260, startPt.y));
      const radius = 160;
      await page.mouse.move(startPt.x, startPt.y);
      await page.mouse.down({ button: btn });
      const steps = 120;
      for (let i = 1; i <= steps; i++) {
        const angle = (i / steps) * Math.PI * 2;
        await page.mouse.move(cx + (Math.cos(angle) - 1) * radius, cy + Math.sin(angle) * radius);
        if (i === 40 || i === 60 || i === 80) {
          const cur = await readViewportTransform(page);
          maxPanDeltaPx = Math.max(maxPanDeltaPx, Math.round(Math.hypot(cur.x - beforePan.x, cur.y - beforePan.y)));
        }
        await page.waitForTimeout(8);
      }
      await page.mouse.up({ button: btn });
    });
    if (maxPanDeltaPx < 50) throw new Error(`G1 pan displacement too small (${maxPanDeltaPx}px) in ${spec.id}`);
    results['G1:pan-overview'] = { ...m, displacement: `${maxPanDeltaPx}px` };
  }

  // G2: pan-crossing at 100% zoom (wide pan crossing viewport bounds)
  await setZoomPercent(page, 100);
  await setPointerMode(page, 'pan');
  {
    const startPt = await findEmptyPanePoint(page);
    const btn = startPt.emptyPane ? 'left' : 'middle';
    const beforePan = await readViewportTransform(page);
    let maxPanDeltaPx = 0;
    const m = await measureGesture(page, cdp, serverStats, async () => {
      await page.mouse.move(startPt.x, startPt.y);
      await page.mouse.down({ button: btn });
      const steps = 120;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const x = startPt.x + Math.sin(t * Math.PI * 2) * 380;
        const y = startPt.y + (Math.cos(t * Math.PI) - 1) * 240;
        await page.mouse.move(x, y);
        if (i === 30 || i === 60 || i === 90) {
          const cur = await readViewportTransform(page);
          maxPanDeltaPx = Math.max(maxPanDeltaPx, Math.round(Math.hypot(cur.x - beforePan.x, cur.y - beforePan.y)));
        }
        await page.waitForTimeout(8);
      }
      await page.mouse.up({ button: btn });
    });
    if (maxPanDeltaPx < 100) throw new Error(`G2 pan displacement too small (${maxPanDeltaPx}px) in ${spec.id}`);
    results['G2:pan-crossing'] = { ...m, displacement: `${maxPanDeltaPx}px` };
  }

  // G3: zoom-sweep (100% -> ~25% -> 100% via CDP Control+wheel / pinch emulation)
  await setZoomPercent(page, 100);
  {
    let minZoom = 1;
    let maxZoom = 1;
    const m = await measureGesture(page, cdp, serverStats, async () => {
      for (let i = 0; i < 20; i++) {
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: 5, modifiers: 2,
        });
        await page.waitForTimeout(16);
      }
      minZoom = (await readViewportTransform(page)).zoom;
      for (let i = 0; i < 20; i++) {
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: -5, modifiers: 2,
        });
        await page.waitForTimeout(16);
      }
      maxZoom = Math.max(minZoom, (await readViewportTransform(page)).zoom);
    });
    const zoomSpanPct = Math.round((maxZoom - minZoom) * 100);
    if (zoomSpanPct < 35) {
      throw new Error(`G3 zoom span too small (${zoomSpanPct}%, min=${minZoom.toFixed(2)}, max=${maxZoom.toFixed(2)}) in ${spec.id}`);
    }
    results['G3:zoom-sweep'] = { ...m, displacement: `${Math.round(minZoom * 100)}-${Math.round(maxZoom * 100)}%` };
  }

  // G4: node-drag (find a visible image material node card without video/nodrag hit blocker at 60% zoom)
  await setZoomPercent(page, 60);
  await setPointerMode(page, 'select');
  const dragBox = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('.react-flow__node-material'));
    const pick = (requireImage) => {
      for (const nodeEl of nodes) {
        if (requireImage && !nodeEl.querySelector('.wf-media-preview__media--image')) continue;
        const card = nodeEl.querySelector('.wf-material-node__card');
        if (!card) continue;
        const r = card.getBoundingClientRect();
        if (r.left <= 120 || r.right >= 1200 || r.top <= 100 || r.bottom >= 760 || r.width <= 30 || r.height <= 30) {
          continue;
        }
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit && nodeEl.contains(hit) && !hit.closest('.nodrag, video, button, input, textarea')) {
          return { nodeId: nodeEl.getAttribute('data-id'), x, y };
        }
      }
      return null;
    };
    return pick(true) || pick(false);
  });
  if (!dragBox || !dragBox.nodeId) throw new Error(`No draggable visible material node found in ${spec.id}`);

  {
    const readNodePos = async () => page.evaluate((id) => {
      const el = document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
      if (!(el instanceof HTMLElement)) return { x: 0, y: 0 };
      const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(el.style.transform);
      return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: 0, y: 0 };
    }, dragBox.nodeId);

    const startPos = await readNodePos();
    let midPos = startPos;
    const m = await measureGesture(page, cdp, serverStats, async () => {
      await page.mouse.move(dragBox.x, dragBox.y);
      await page.mouse.down();
      const steps = 90;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        await page.mouse.move(dragBox.x + Math.sin(t * Math.PI * 2) * 140, dragBox.y + Math.cos(t * Math.PI * 2) * 80);
        if (i === 45) midPos = await readNodePos();
        await page.waitForTimeout(8);
      }
      await page.mouse.up();
    });
    const dragDeltaPx = Math.round(Math.hypot(midPos.x - startPos.x, midPos.y - startPos.y));
    if (dragDeltaPx < 30) throw new Error(`G4 node drag displacement too small (${dragDeltaPx}px) for ${dragBox.nodeId} in ${spec.id}`);
    results['G4:node-drag'] = { ...m, displacement: `${dragDeltaPx}px` };
  }

  // G5: hover-sweep across up to 10 visible nodes
  await setZoomPercent(page, spec.overviewZoom);
  const hoverTargets = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('.react-flow__node .wf-material-node__card'))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.left >= 40 && r.right <= 1400 && r.top >= 60 && r.bottom <= 840 && r.width > 10)
      .slice(0, 10)
      .map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }));
  });

  results['G5:hover-sweep'] = await measureGesture(page, cdp, serverStats, async () => {
    for (const pt of hoverTargets) {
      await page.mouse.move(pt.x, pt.y, { steps: 4 });
      await page.waitForTimeout(60);
    }
    await page.mouse.move(24, 200);
  });

  return results;
}

// ---------------------------------------------------------------------------
// Main Runner & Reporting
// ---------------------------------------------------------------------------

function formatReport(report, baseline) {
  console.log('\n==================== omnimux-workflow 画布前端性能基线 ====================');
  console.log(`Renderer: ${report.meta.gpuRenderer || 'unknown'} | Viewport: 1440x900 @2x`);
  for (const [wid, wData] of Object.entries(report.workloads)) {
    console.log(`\n--- ${wData.name} (${wData.nodeCount} nodes / ${wData.edgeCount} edges) ---`);
    console.log('Gesture           | AvgFPS | P50ms | P95ms | P99ms | Drop% | Sev% | LoAF | ScriptMs | StyleMs | LayoutMs | AttrMut | HdrMut | ChildMut | Disp');
    for (const [gid, g] of Object.entries(wData.gestures)) {
      const base = baseline?.workloads?.[wid]?.gestures?.[gid];
      const fpsDelta = base ? ` (${g.avgFps - base.avgFps >= 0 ? '+' : ''}${(g.avgFps - base.avgFps).toFixed(1)})` : '';
      const scriptDelta = base && base.scriptMs > 0
        ? ` (${(((g.scriptMs - base.scriptMs) / base.scriptMs) * 100).toFixed(0)}%)`
        : '';
      console.log(
        `${gid.padEnd(17)} | ${`${g.avgFps}${fpsDelta}`.padStart(6)} | ${String(g.p50Ms).padStart(5)} | ${String(g.p95Ms).padStart(5)} | ${String(g.p99Ms).padStart(5)} | ${String(g.droppedPct).padStart(5)} | ${String(g.severeJankPct).padStart(4)} | ${String(g.loafCount).padStart(4)} | ${`${g.scriptMs}${scriptDelta}`.padStart(8)} | ${String(g.recalcStyleMs).padStart(7)} | ${String(g.layoutMs).padStart(8)} | ${String(g.mutations.attrMutations).padStart(7)} | ${String(g.mutations.headerStyleMutations).padStart(6)} | ${String(g.mutations.childListMutations).padStart(8)} | ${g.displacement || '-'}`,
      );
    }
  }
}

async function main() {
  const pw = await loadPlaywrightCore();
  const chromium = pw.chromium ?? pw.default?.chromium;
  if (!chromium) throw new Error('playwright-core chromium export not available');
  const chromePath = findChromeBinary();
  const ffmpegPath = findFfmpeg();
  const bundleCode = readFileSync(BUNDLE_PATH);

  const tempDir = mkdtempSync(join(tmpdir(), 'omnimux-canvas-perf-'));
  let browser;
  let serverObj;
  try {
    const mediaFixtures = createMediaFixtures(tempDir, ffmpegPath);
    const activeSpecs = WORKLOAD_SPECS.filter((s) => selectedWorkloads.has(s.id));
    if (activeSpecs.length === 0) throw new Error(`No workloads matched --workloads=${workloadsArg}`);

    const workspaces = new Map();
    for (const spec of activeSpecs) {
      const graph = buildWorkloadGraph(spec);
      workspaces.set(spec.id, {
        id: spec.id,
        name: spec.name,
        version: 1,
        nodes: graph.nodes,
        edges: graph.edges,
        settings: { maxParallel: 4 },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
    }

    serverObj = await startBenchServer(bundleCode, mediaFixtures, workspaces);
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: !headed,
      args: [
        '--enable-gpu',
        '--ignore-gpu-blocklist',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
      ],
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => {
      console.error('[bench pageerror]', err?.message ?? String(err));
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');

    const gpuRenderer = await page.evaluate(() => {
      try {
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
        if (!gl) return 'no-webgl';
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
      } catch (err) {
        void err;
        return 'unknown';
      }
    });

    const report = {
      timestamp: new Date().toISOString(),
      meta: { gpuRenderer, chromePath: 'chrome', viewport: '1440x900@2x' },
      workloads: {},
    };

    for (const spec of activeSpecs) {
      const ws = workspaces.get(spec.id);
      await page.goto(`http://127.0.0.1:${serverObj.port}/?ws=${encodeURIComponent(spec.id)}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.locator('.react-flow__viewport').waitFor({ state: 'visible', timeout: 15000 });
      await page.waitForFunction(
        () => document.querySelectorAll('.react-flow__node').length > 0,
        { timeout: 15000 },
      );
      // Settle initial images/videos metadata
      await page.evaluate(async () => {
        const imgs = Array.from(document.querySelectorAll('.react-flow__node img'));
        const videos = Array.from(document.querySelectorAll('.react-flow__node video'));
        await Promise.race([
          Promise.all([
            ...imgs.map((img) => img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; })),
            ...videos.map((v) => v.readyState >= 1 ? Promise.resolve() : new Promise((r) => { v.onloadedmetadata = r; v.onerror = r; })),
          ]),
          new Promise((r) => setTimeout(r, 4000)),
        ]);
      });
      await page.waitForTimeout(300);

      const gestures = await runGesturesForWorkload(page, cdp, serverObj.stats, spec);
      report.workloads[spec.id] = {
        name: spec.name,
        nodeCount: ws.nodes.length,
        edgeCount: ws.edges.length,
        gestures,
      };
    }

    const baseline = baselinePath && existsSync(baselinePath)
      ? JSON.parse(readFileSync(baselinePath, 'utf8'))
      : null;

    formatReport(report, baseline);
    if (outPath) {
      writeFileSync(outPath, JSON.stringify(report, null, 2));
      console.log(`\nSaved JSON report to ${outPath}`);
    }
  } finally {
    await browser?.close().catch((err) => { void err; });
    serverObj?.server.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await main();
