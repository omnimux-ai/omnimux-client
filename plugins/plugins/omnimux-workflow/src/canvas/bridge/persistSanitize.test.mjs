/**
 * 持久化消毒契约：选中 / measure / dragging 不得脏签名，也不得落盘。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sanitizeEdges, sanitizeNodes, signatureOf } from './persistSanitize.ts';
import {
  applyLegacyWorkflowMediaProbe,
  collectLegacyWorkflowMediaUrls,
  projectFileMediaUrl,
} from '../../shared/localMedia.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('仅 selected 变化 → 签名不变', () => {
  const base = [
    {
      id: 'n1',
      type: 'material',
      position: { x: 10, y: 20 },
      data: { label: 'a', materialType: 'text' },
      selected: false,
    },
  ];
  const picked = [{ ...base[0], selected: true }];
  assert.equal(signatureOf(base, []), signatureOf(picked, []));
});

test('仅 measured / dragging / positionAbsolute 变化 → 签名不变', () => {
  const clean = [
    {
      id: 'n1',
      type: 'material',
      position: { x: 120, y: 120 },
      data: { label: '', materialType: 'text', nodeWidth: 325 },
    },
  ];
  const measured = [
    {
      ...clean[0],
      measured: { width: 325, height: 242 },
      dragging: true,
      positionAbsolute: { x: 120, y: 120 },
      resizing: false,
    },
  ];
  assert.equal(signatureOf(clean, []), signatureOf(measured, []));
});

test('sanitizeNodes 白名单：丢掉 measured/dragging，selected 强制 false，剥 __catalog', () => {
  const [out] = sanitizeNodes([
    {
      id: 'n1',
      type: 'material',
      position: { x: 1, y: 2 },
      data: { label: 'x', __catalog: { tools: [] } },
      selected: true,
      measured: { width: 100, height: 80 },
      dragging: true,
      positionAbsolute: { x: 1, y: 2 },
      width: 100,
      parentId: 'g1',
    },
  ]);
  assert.equal(out.selected, false);
  assert.equal(out.width, 100);
  assert.equal(out.parentId, 'g1');
  assert.equal('measured' in out, false);
  assert.equal('dragging' in out, false);
  assert.equal('positionAbsolute' in out, false);
  assert.equal('__catalog' in out.data, false);
  assert.equal(out.data.label, 'x');
});

test('runtime workspace identity is absent from PUT nodes and does not dirty the signature', () => {
  const base = [{
    id: 'n1',
    type: 'material',
    position: { x: 0, y: 0 },
    data: { label: 'reference', workspaceId: 'business-field' },
  }];
  const withIdentity = (id) => [{
    ...base[0],
    data: { ...base[0].data, __workspaceId: id },
  }];
  const a = withIdentity('workspace-A');
  const b = withIdentity('workspace-B');
  const putNodes = sanitizeNodes(a, { workspaceId: 'workspace-A' });
  assert.deepEqual(putNodes, sanitizeNodes(base, { workspaceId: 'workspace-A' }));
  assert.equal('__workspaceId' in putNodes[0].data, false);
  assert.equal(putNodes[0].data.workspaceId, 'business-field');
  assert.equal(a[0].data.__workspaceId, 'workspace-A', 'live async identity remains available');
  assert.equal(signatureOf(a, []), signatureOf(base, []));
  assert.equal(signatureOf(b, []), signatureOf(base, []));
});

test('sanitizeNodes 保留 extent: parent 与 parentId，供分组重开后约束子节点', () => {
  const [out] = sanitizeNodes([
    {
      id: 'child',
      type: 'material',
      position: { x: 32, y: 32 },
      data: { label: 'in-group' },
      parentId: 'group_1',
      extent: 'parent',
      measured: { width: 100, height: 80 },
    },
  ]);
  assert.equal(out.parentId, 'group_1');
  assert.equal(out.extent, 'parent');
  assert.equal('measured' in out, false);
});

test('sanitizeEdges 丢掉 selected，保留连接字段', () => {
  const [out] = sanitizeEdges([
    {
      id: 'e1',
      source: 'a',
      target: 'b',
      sourceHandle: 'out',
      targetHandle: 'in',
      type: 'animated',
      selected: true,
      animated: true,
    },
  ]);
  assert.equal(out.source, 'a');
  assert.equal(out.target, 'b');
  assert.equal(out.type, 'animated');
  assert.equal(out.animated, true);
  assert.equal('selected' in out, false);
});

test('sanitizeNodes 剥 realPath / blob；relativePath 派生 project-file URL', () => {
  const [stripped] = sanitizeNodes([
    {
      id: 'n1',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        realPath: '/Users/me/hero.png',
        mediaUrl: 'blob:http://localhost/abc',
        mediaAssets: [{ type: 'image', url: 'blob:http://localhost/abc', path: '/Users/me/hero.png' }],
      },
    },
  ]);
  assert.equal('realPath' in stripped.data, false);
  assert.equal(String(stripped.data.mediaUrl || '').startsWith('blob:'), false);
  assert.equal('mediaUrl' in stripped.data, false);
  assert.equal('mediaAssets' in stripped.data, false);

  const [relative] = sanitizeNodes(
    [
      {
        id: 'n1',
        type: 'material',
        position: { x: 0, y: 0 },
        data: {
          materialType: 'image',
          relativePath: 'artifacts/out.png',
          assetId: 'ast_1',
          realPath: '/Users/me/hero.png',
          mediaUrl: 'blob:http://localhost/abc',
          mediaAssets: [{ type: 'image', url: 'blob:http://localhost/abc', path: '/Users/me/hero.png' }],
        },
      },
    ],
    { workspaceId: 'ws_abc' },
  );
  assert.equal('realPath' in relative.data, false);
  assert.equal(relative.data.relativePath, 'artifacts/out.png');
  assert.match(String(relative.data.mediaUrl), /\/api\/workspaces\/ws_abc\/file\?rel=/);
  assert.equal(relative.data.mediaAssets[0].relativePath, 'artifacts/out.png');
  assert.equal(relative.data.mediaAssets[0].assetId, 'ast_1');
  assert.equal('path' in relative.data.mediaAssets[0], false);
  assert.equal(JSON.stringify(relative).includes('/Users'), false);

  const [orphan] = sanitizeNodes([
    {
      id: 'n2',
      type: 'material',
      position: { x: 0, y: 0 },
      data: { mediaUrl: 'blob:orphan', mediaAssets: [{ type: 'image', url: 'blob:orphan' }] },
    },
  ]);
  assert.equal('mediaUrl' in orphan.data, false);
  assert.equal('mediaAssets' in orphan.data, false);
});

test('sanitizeNodes preserves a verified project-file revision only for the same workspace and file', () => {
  const workspaceId = 'ws_abc';
  const relativePath = 'assets/voice.wav';
  const url = `/omnimux-workflow/api/workspaces/${workspaceId}/file?rel=assets%2Fvoice.wav`;
  const verifiedUrl = `${url}&rev=sha256%3A${'a'.repeat(64)}`;
  const node = {
    id: 'voice',
    type: 'material',
    position: { x: 0, y: 0 },
    data: { materialType: 'audio', relativePath, mediaUrl: verifiedUrl, mediaAssets: [{ url: verifiedUrl }] },
  };
  const sanitize = (workspace, previous) => sanitizeNodes([{
    ...node,
    data: { ...node.data, mediaUrl: previous, mediaAssets: [{ url: previous }] },
  }], { workspaceId: workspace })[0].data;

  const saved = sanitize(workspaceId, verifiedUrl);
  assert.equal(saved.mediaUrl, verifiedUrl);
  assert.equal(saved.mediaAssets[0].url, verifiedUrl);
  assert.notEqual(signatureOf([node], [], { workspaceId }), signatureOf([
    { ...node, data: { ...node.data, mediaUrl: url, mediaAssets: [{ url }] } },
  ], [], { workspaceId }));

  const redirected = sanitize(workspaceId, verifiedUrl.replace('voice.wav', 'other.wav'));
  assert.equal(redirected.mediaUrl, url);
  assert.equal(redirected.mediaAssets[0].url, url);

  const moved = sanitize('ws_other', verifiedUrl);
  const movedUrl = url.replace(workspaceId, 'ws_other');
  assert.equal(moved.mediaUrl, movedUrl);
  assert.equal(moved.mediaAssets[0].url, movedUrl);
});

test('仅 nodeHeight / width / height 变化 → 签名不变', () => {
  const base = [
    {
      id: 'n1',
      type: 'material',
      position: { x: 0, y: 0 },
      data: { label: '', materialType: 'image', nodeWidth: 350 },
    },
  ];
  const measured = [
    {
      ...base[0],
      width: 350,
      height: 362,
      data: { ...base[0].data, nodeHeight: 362 },
    },
  ];
  assert.equal(signatureOf(base, []), signatureOf(measured, []));
});

test('剥 outputVideoUrl / thumbnailUrl 的 blob，签名与无 blob 一致', () => {
  const clean = [
    {
      id: 'n1',
      type: 'material',
      position: { x: 0, y: 0 },
      data: { label: '视频合成 - 导出产物', materialType: 'video', status: 'done' },
    },
  ];
  const withBlob = [
    {
      ...clean[0],
      data: {
        ...clean[0].data,
        outputVideoUrl: 'blob:http://127.0.0.1:45120/abc',
        thumbnailUrl: 'blob:http://127.0.0.1:45120/def',
      },
    },
  ];
  const [out] = sanitizeNodes(withBlob);
  assert.equal('outputVideoUrl' in out.data, false);
  assert.equal('thumbnailUrl' in out.data, false);
  assert.equal(signatureOf(clean, []), signatureOf(withBlob, []));
});

test('真位移 / 改 data 会变脏', () => {
  const a = signatureOf(
    [{ id: 'n1', type: 'material', position: { x: 0, y: 0 }, data: { label: '' } }],
    [],
  );
  const moved = signatureOf(
    [{ id: 'n1', type: 'material', position: { x: 40, y: 0 }, data: { label: '' } }],
    [],
  );
  const edited = signatureOf(
    [{ id: 'n1', type: 'material', position: { x: 0, y: 0 }, data: { label: 'hi' } }],
    [],
  );
  assert.notEqual(a, moved);
  assert.notEqual(a, edited);
});

test('源码契约：persistence 用 persistSanitize，不再本地展开 {...node}', () => {
  const persistSrc = readFileSync(join(here, 'useWorkspacePersistence.ts'), 'utf8');
  assert.match(persistSrc, /from '\.\/persistSanitize'/);
  assert.match(persistSrc, /from '\.\/persistConflict'/);
  assert.match(persistSrc, /decideRemoteVersionAdvance/);
  assert.match(persistSrc, /sanitizeNodes|signatureOf/);
  assert.equal(
    /function sanitizeNodes\(/.test(persistSrc),
    false,
    'sanitizeNodes 应迁到 persistSanitize.ts',
  );
  assert.equal(
    /\{\s*\.\.\.node,\s*data,\s*selected:\s*false\s*\}/.test(persistSrc),
    false,
    '禁止展开 node 把 measured 带回签名',
  );
});

test('sanitizeNodes syncs previewUrl to projectFileMediaUrl when relativePath and workspaceId exist', () => {
  const sha = 'e'.repeat(64);
  const expectedUrl = projectFileMediaUrl('ws_sync', 'assets/imported/hero.png', sha);
  const [out] = sanitizeNodes([{
    id: 'n1',
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      materialType: 'image',
      relativePath: 'assets/imported/hero.png',
      sha256: sha,
      mediaUrl: '/omnimux-workflow/media/stale.png',
      previewUrl: '/omnimux-workflow/media/stale.png',
    },
  }], { workspaceId: 'ws_sync' });
  assert.equal(out.data.mediaUrl, expectedUrl);
  assert.equal(out.data.previewUrl, expectedUrl);
});

test('legacy /omnimux-workflow/media/ probe collects only non-persisted nodes and marks missing URLs offline', () => {
  const nodes = [
    {
      id: 'legacy_missing',
      type: 'material',
      data: { materialType: 'video', status: 'ready', mediaUrl: '/omnimux-workflow/media/videos/gone.mp4' },
    },
    {
      id: 'legacy_ok',
      type: 'material',
      data: { materialType: 'image', status: 'ready', previewUrl: '/omnimux-workflow/media/images/ok.png' },
    },
    {
      id: 'project_bound',
      type: 'material',
      data: {
        materialType: 'video',
        status: 'ready',
        relativePath: 'assets/imported/safe.mp4',
        previewUrl: '/omnimux-workflow/media/videos/gone.mp4',
      },
    },
  ];
  const collected = collectLegacyWorkflowMediaUrls(nodes);
  assert.deepEqual(
    collected.map((entry) => [entry.nodeId, entry.url]),
    [
      ['legacy_missing', '/omnimux-workflow/media/videos/gone.mp4'],
      ['legacy_ok', '/omnimux-workflow/media/images/ok.png'],
    ],
  );
  const patched = applyLegacyWorkflowMediaProbe(nodes, new Set(['/omnimux-workflow/media/videos/gone.mp4']));
  assert.equal(patched[0].data.status, 'offline');
  assert.equal(patched[0].data.isMissing, true);
  assert.equal(patched[1], nodes[1]);
  assert.equal(patched[2], nodes[2]);
});

test('源码契约：WorkspaceStore 落盘 zod cleaned，不是原始 next', () => {
  const storeSrc = readFileSync(
    join(here, '../../workflow/workspace/WorkspaceStore.ts'),
    'utf8',
  );
  assert.match(storeSrc, /const cleaned = strict\.data/);
  assert.match(storeSrc, /atomicWriteJson\(fileOf\(id\), cleaned\)/);
  assert.equal(
    /atomicWriteJson\(fileOf\(id\), next\)/.test(storeSrc),
    false,
    '不得把未 strip 的 next 写盘',
  );
});

test('sanitizeNodes mirrors relPath/relativePath and preserves sha256 while stripping realPath and unsafe paths', () => {
  const digest = 'A'.repeat(64);
  const expectedDigest = 'a'.repeat(64);
  const workspaceId = 'ws_durable';

  const [mirroredFromRelPath] = sanitizeNodes(
    [
      {
        id: 'n-rel',
        type: 'material',
        position: { x: 0, y: 0 },
        data: {
          materialType: 'image',
          nodeKind: 'import',
          relPath: 'assets\\imported\\scene.png',
          sha256: digest,
          realPath: '/Users/me/scene.png',
          real_path: '/Users/me/scene.png',
          assetId: 'ast_rel',
          mediaAssets: [{ type: 'image', url: 'blob:http://localhost/tmp', path: '/Users/me/scene.png' }],
        },
      },
    ],
    { workspaceId },
  );

  assert.equal('realPath' in mirroredFromRelPath.data, false);
  assert.equal('real_path' in mirroredFromRelPath.data, false);
  assert.equal(mirroredFromRelPath.data.relativePath, 'assets/imported/scene.png');
  assert.equal(mirroredFromRelPath.data.relPath, 'assets/imported/scene.png');
  assert.equal(mirroredFromRelPath.data.sha256, expectedDigest);
  assert.equal(
    mirroredFromRelPath.data.mediaUrl,
    `/omnimux-workflow/api/workspaces/${workspaceId}/file?rel=assets%2Fimported%2Fscene.png&rev=sha256%3A${expectedDigest}`,
  );
  assert.equal(mirroredFromRelPath.data.mediaAssets[0].relativePath, 'assets/imported/scene.png');
  assert.equal(mirroredFromRelPath.data.mediaAssets[0].relPath, 'assets/imported/scene.png');
  assert.equal(mirroredFromRelPath.data.mediaAssets[0].sha256, expectedDigest);
  assert.equal('path' in mirroredFromRelPath.data.mediaAssets[0], false);

  // External file without relPath still retains sha256 when realPath is stripped.
  const [externalNode] = sanitizeNodes([
    {
      id: 'n-ext',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'video',
        realPath: '/Users/me/clip.mp4',
        mediaUrl: '/omnimux-workflow/api/local-file?path=%2FUsers%2Fme%2Fclip.mp4',
        sha256: digest,
        mediaAssets: [{ type: 'video', url: '/omnimux-workflow/api/local-file?path=%2FUsers%2Fme%2Fclip.mp4', path: '/Users/me/clip.mp4' }],
      },
    },
  ]);
  assert.equal('realPath' in externalNode.data, false);
  assert.equal(externalNode.data.sha256, expectedDigest);
  assert.equal(externalNode.data.mediaAssets[0].sha256, expectedDigest);
  assert.equal('path' in externalNode.data.mediaAssets[0], false);

  // Traversal / absolute relPath and malformed sha256 are stripped.
  const [unsafe] = sanitizeNodes([
    {
      id: 'n-unsafe',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        relativePath: '../secret.png',
        relPath: '/etc/passwd',
        sha256: 'not-a-digest',
        mediaAssets: [{ type: 'image', relPath: '../secret.png', sha256: '1234' }],
      },
    },
  ], { workspaceId });
  assert.equal('relativePath' in unsafe.data, false);
  assert.equal('relPath' in unsafe.data, false);
  assert.equal('sha256' in unsafe.data, false);
  assert.equal('mediaAssets' in unsafe.data, false);

  // When relPath exists without workspaceId, local-file URLs inside mediaAssets[] are also stripped.
  const [noWsLocal] = sanitizeNodes([
    {
      id: 'n-no-ws',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        relPath: 'assets/imported/no-ws.png',
        sha256: digest,
        mediaUrl: '/omnimux-workflow/api/local-file?path=%2FUsers%2Fme%2Fno-ws.png',
        mediaAssets: [
          {
            type: 'image',
            url: '/omnimux-workflow/api/local-file?path=%2FUsers%2Fme%2Fno-ws.png',
            path: '/Users/me/no-ws.png',
          },
        ],
      },
    },
  ]);
  assert.equal(noWsLocal.data.relPath, 'assets/imported/no-ws.png');
  assert.equal('mediaUrl' in noWsLocal.data, false);
  assert.equal('url' in noWsLocal.data.mediaAssets[0], false);
  assert.equal(noWsLocal.data.mediaAssets[0].relPath, 'assets/imported/no-ws.png');
  assert.equal(noWsLocal.data.mediaAssets[0].sha256, expectedDigest);
});
