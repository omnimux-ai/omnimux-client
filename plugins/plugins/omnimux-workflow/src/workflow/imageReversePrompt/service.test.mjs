import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createImageReversePromptRoutes } from '../routes/imageReversePromptRoutes.ts';
import { parseReversePromptImageRequest } from './schema.ts';
import { createImageReversePromptService } from './service.ts';
import { WORKFLOW_IMAGE_REVERSE_PROMPT_SKILL } from '../workflowSkills.ts';

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'omx-rev-prompt-'));
  const workspacesDir = join(root, 'workspaces');
  const projectDir = join(root, 'project');
  const mediaDir = join(root, 'media');
  const outsideDir = join(root, 'outside');
  mkdirSync(join(projectDir, 'assets'), { recursive: true });
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(join(workspacesDir, 'ws1'), { recursive: true });

  const goodImg = join(projectDir, 'assets', 'hero.png');
  writeFileSync(goodImg, 'png-v1');
  const secretFile = join(outsideDir, 'secret.png');
  writeFileSync(secretFile, 'do-not-read');
  const escapeLink = join(projectDir, 'assets', 'escape.png');
  symlinkSync(secretFile, escapeLink);

  t.after(() => rmSync(root, { recursive: true, force: true }));

  const store = {
    workspacesDir,
    get(id) {
      if (id !== 'ws1') throw Object.assign(new Error('not found'), { code: 'workspace-not-found' });
      return { id: 'ws1', nodes: [], edges: [] };
    },
    resolveProjectRoot(id) {
      return id === 'ws1' ? { path: projectDir } : null;
    },
  };

  const catalog = {
    text: [{
      id: 'vision-text-1',
      selectable: true,
      executionStatus: 'ready',
      inputCapability: { modalities: ['text', 'image'] },
    }],
    defaults: { analysis: 'vision-text-1' },
  };

  return { root, projectDir, mediaDir, outsideDir, goodImg, secretFile, escapeLink, store, catalog };
}

describe('imageReversePrompt service & route', () => {
  it('rejects blob URLs and control characters in request schema', () => {
    assert.throws(() => parseReversePromptImageRequest({ nodeId: 'n1', imagePath: 'blob:http://localhost/1' }));
    assert.throws(() => parseReversePromptImageRequest({ nodeId: '', imagePath: 'assets/a.png' }));
    assert.throws(() => parseReversePromptImageRequest({ nodeId: 'n1\n', imagePath: 'assets/a.png' }));
  });

  it('blocks ../ traversal, symlink escapes, and paths outside workspace/mediaDir', async (t) => {
    const fx = makeFixture(t);
    const service = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => (name === 'modelCatalog' ? { list: () => fx.catalog } : { run: async () => ({}) }),
    });

    await assert.rejects(
      () => service('ws1', { nodeId: 'n1', imagePath: '/omnimux-workflow/api/workspaces/ws1/file?rel=../../outside/secret.png', title: 't', locale: 'zh' }),
      { code: 'path-denied' },
    );
    await assert.rejects(
      () => service('ws1', { nodeId: 'n1', imagePath: '/omnimux-workflow/api/workspaces/ws1/file?rel=assets/escape.png', title: 't', locale: 'zh' }),
      { code: 'path-denied' },
    );
    await assert.rejects(
      () => service('ws1', { nodeId: 'n1', imagePath: `/omnimux-workflow/api/local-file?path=${encodeURIComponent(fx.secretFile)}`, title: 't', locale: 'zh' }),
      { code: 'path-denied' },
    );
  });

  it('calls headlessSkill without reasoning field and verifies fingerprint invalidation', async (t) => {
    const fx = makeFixture(t);
    let capturedReq = null;
    const service = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => {
        if (name === 'modelCatalog') return { list: () => fx.catalog };
        if (name === 'headlessSkill') {
          return {
            async run(req) {
              capturedReq = req;
              assert.equal(await req.verifyFingerprint(), true);
              return {
                data: {
                  prompt: '浅灰背景商业棚拍人像',
                  subject: '年轻女性',
                  composition: '半身平视',
                  lighting: '柔和漫射光',
                  style_tags: ['写实', '棚拍'],
                  negative_hints: '水印',
                },
              };
            },
          };
        }
        return undefined;
      },
    });

    const result = await service('ws1', {
      nodeId: 'n1',
      imagePath: '/omnimux-workflow/api/workspaces/ws1/file?rel=assets/hero.png',
      title: '主图',
      locale: 'zh',
    });

    assert.equal(result.prompt, '浅灰背景商业棚拍人像');
    assert.deepEqual(result.styleTags, ['写实', '棚拍']);
    assert.equal(result.model, 'vision-text-1');
    assert.equal(capturedReq.skillName, WORKFLOW_IMAGE_REVERSE_PROMPT_SKILL);
    assert.equal(capturedReq.modality, 'image');
    assert.equal('reasoning' in capturedReq, false, 'image requests must never pass reasoning');
    assert.equal(capturedReq.references[0].mime, 'image/png');

    // Mutate file and verify fingerprint check turns false
    writeFileSync(fx.goodImg, 'png-v2-changed-bytes');
    assert.equal(await capturedReq.verifyFingerprint(), false);
  });

  it('returns 502 when headlessSkill or image model is unavailable and 409 on stale input', async (t) => {
    const fx = makeFixture(t);
    const noSeam = createImageReversePromptService({ store: fx.store, mediaDir: fx.mediaDir });
    await assert.rejects(
      () => noSeam('ws1', { nodeId: 'n1', imagePath: 'assets/hero.png', title: 't', locale: 'zh' }),
      { code: 'analyze-unavailable', status: 502 },
    );

    const noModel = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => (name === 'headlessSkill' ? { run: async () => ({}) } : { list: () => ({ text: [] }) }),
    });
    await assert.rejects(
      () => noModel('ws1', { nodeId: 'n1', imagePath: 'assets/hero.png', title: 't', locale: 'zh' }),
      { code: 'analyze-model-unavailable', status: 502 },
    );

    const stale = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => {
        if (name === 'modelCatalog') return { list: () => fx.catalog };
        return { run: async () => { throw Object.assign(new Error('stale'), { code: 'headless-skill-stale-input' }); } };
      },
    });
    await assert.rejects(
      () => stale('ws1', { nodeId: 'n1', imagePath: 'assets/hero.png', title: 't', locale: 'zh' }),
      { code: 'stale-input', status: 409 },
    );
  });

  it('route enforces assertLocalWrite (403 cross-origin)', async (t) => {
    const fx = makeFixture(t);
    const routes = createImageReversePromptRoutes({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => {
        if (name === 'modelCatalog') return { list: () => fx.catalog };
        return {
          run: async () => ({
            data: { prompt: 'ok', subject: '', composition: '', lighting: '', style_tags: [], negative_hints: '' },
          }),
        };
      },
    });

    const denied = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws1/reverse-prompt-image', {
      method: 'POST',
      url: '/omnimux-workflow/api/workspaces/ws1/reverse-prompt-image',
      origin: 'https://evil.example',
      host: '127.0.0.1:4100',
      body: { nodeId: 'n1', imagePath: 'assets/hero.png' },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error, 'not-local');

    const badId = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/%E0%A4%A/reverse-prompt-image', {
      method: 'POST',
      url: '/omnimux-workflow/api/workspaces/%E0%A4%A/reverse-prompt-image',
      origin: 'http://127.0.0.1:4100',
      host: '127.0.0.1:4100',
      body: { nodeId: 'n1', imagePath: 'assets/hero.png' },
    });
    assert.equal(badId.status, 400);
    assert.equal(badId.body.error, 'invalid-id');
  });

  it('rejects file://, loopback proxy, private IP, credentialed URLs, and accepts public https:// URLs', async (t) => {
    const fx = makeFixture(t);
    let capturedUrl = '';
    const service = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => {
        if (name === 'modelCatalog') return { list: () => fx.catalog };
        return {
          run: async (req) => {
            capturedUrl = req.references[0].pathOrUrl;
            return {
              mode: 'live',
              data: { prompt: 'remote ok', subject: '', composition: '', lighting: '', style_tags: [], negative_hints: '' },
            };
          },
        };
      },
    });

    for (const bad of [
      'file:///etc/passwd',
      'http://127.0.0.1:4100/omnimux-workflow/api/local-file?path=/etc/passwd',
      'http://localhost/omnimux-viewer/asset?p=L2V0Yy9wYXNzd2Q',
      'http://[::1]:4100/api/local-file?path=/tmp/secret.png',
      'http://[::ffff:127.0.0.1]/a.png',
      'http://10.0.0.5/internal.png',
      'http://169.254.169.254/latest/meta-data',
      'https://user:pass@example.com/a.png',
      'http://metadata/secret.png',
    ]) {
      await assert.rejects(
        () => service('ws1', { nodeId: 'n1', imagePath: bad, title: 't', locale: 'zh' }),
        { code: 'path-denied' },
        `must reject ${bad}`,
      );
    }

    const remote = await service('ws1', {
      nodeId: 'n1',
      imagePath: 'https://example.com/sample.png',
      title: 'remote',
      locale: 'en',
    });
    assert.equal(remote.prompt, 'remote ok');
    assert.equal(capturedUrl, 'https://example.com/sample.png');
  });

  it('blocks /media/ traversal even when basename exists, decodes encoded media names, and blocks %00 in ?path=', async (t) => {
    const fx = makeFixture(t);
    mkdirSync(join(fx.mediaDir, 'images'), { recursive: true });
    writeFileSync(join(fx.mediaDir, 'images', 'hero.png'), 'decoy');
    writeFileSync(join(fx.mediaDir, 'images', 'my photo.png'), 'encoded-ok');

    const service = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => {
        if (name === 'modelCatalog') return { list: () => fx.catalog };
        return {
          run: async () => ({
            mode: 'live',
            data: { prompt: 'ok', subject: '', composition: '', lighting: '', style_tags: [], negative_hints: '' },
          }),
        };
      },
    });

    await assert.rejects(
      () => service('ws1', { nodeId: 'n1', imagePath: '/omnimux-workflow/media/../../outside/hero.png', title: 't', locale: 'zh' }),
      { code: 'path-denied' },
    );
    await assert.rejects(
      () => service('ws1', { nodeId: 'n1', imagePath: `/omnimux-workflow/api/local-file?path=${encodeURIComponent(`${fx.goodImg}\0.png`)}`, title: 't', locale: 'zh' }),
      { code: 'path-denied' },
    );
    const missing = await service('ws1', {
      nodeId: 'n1',
      imagePath: '/omnimux-workflow/media/my%20photo.png',
      title: 't',
      locale: 'zh',
    });
    assert.equal(missing.prompt, 'ok');
  });

  it('returns 404 on missing bound ?rel= without calling sync fallback and maps Hub errors accurately', async (t) => {
    const fx = makeFixture(t);
    let syncFallbackCalled = false;
    const missingSvc = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      resolveProjectFile: () => {
        syncFallbackCalled = true;
        throw Object.assign(new Error('should not run'), { code: 'not-found' });
      },
      getSeam: (name) => (name === 'modelCatalog' ? { list: () => fx.catalog } : { run: async () => ({}) }),
    });
    await assert.rejects(
      () => missingSvc('ws1', { nodeId: 'n1', imagePath: '/omnimux-workflow/api/workspaces/ws1/file?rel=assets/missing.png', title: 't', locale: 'zh' }),
      { code: 'image-not-found', status: 404 },
    );
    assert.equal(syncFallbackCalled, false);

    const nonLive = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => {
        if (name === 'modelCatalog') return { list: () => fx.catalog };
        return { run: async () => ({ mode: 'offline', data: { prompt: 'mock' } }) };
      },
    });
    await assert.rejects(
      () => nonLive('ws1', { nodeId: 'n1', imagePath: 'assets/hero.png', title: 't', locale: 'zh' }),
      { code: 'analyze-unavailable', status: 502 },
    );

    const needsProvider = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => {
        if (name === 'modelCatalog') return { list: () => fx.catalog };
        return { run: async () => { throw Object.assign(new Error('no provider'), { code: 'needs-provider' }); } };
      },
    });
    await assert.rejects(
      () => needsProvider('ws1', { nodeId: 'n1', imagePath: 'assets/hero.png', title: 't', locale: 'zh' }),
      { code: 'analyze-unavailable', status: 502 },
    );

    const invalidRespCases = [
      'text complete produced no text',
      '模型只返回了思考过程，没有给出正文，请重试或增大输出上限',
      'empty Bearer abc123 sk-secret12345678 https://internal.example/v1 /tmp/secret.png',
    ];
    const logged = [];
    const origError = console.error;
    console.error = (...args) => logged.push(args.map(String).join(' '));
    try {
      for (const msg of invalidRespCases) {
        const invalidResp = createImageReversePromptService({
          store: fx.store,
          mediaDir: fx.mediaDir,
          getSeam: (name) => {
            if (name === 'modelCatalog') return { list: () => fx.catalog };
            return { run: async () => { throw Object.assign(new Error(msg), { code: 'omnimux-invalid-response' }); } };
          },
        });
        await assert.rejects(
          () => invalidResp('ws1', { nodeId: 'n1', imagePath: 'assets/hero.png', title: 't', locale: 'zh' }),
          (err) => {
            assert.equal(err.code, 'analyze-empty');
            assert.equal(err.status, 502);
            assert.doesNotMatch(err.message, /渠道配置/);
            assert.doesNotMatch(err.message, /sk-secret|internal\.example|\/tmp\/secret/);
            return true;
          },
        );
      }
      const joined = logged.join('\n');
      assert.match(joined, /Bearer <redacted>/);
      assert.match(joined, /sk-<redacted>/);
      assert.match(joined, /<url>/);
      assert.match(joined, /<path>/);
      assert.doesNotMatch(joined, /abc123|sk-secret12345678|internal\.example|\/tmp\/secret/);
    } finally {
      console.error = origError;
    }
  });

  it('defers model selection to Hub when catalog exposes a configured toolModel', async (t) => {
    const fx = makeFixture(t);
    let capturedReq = null;
    let liveToolModel = 'custom:img-vision';
    const service = createImageReversePromptService({
      store: fx.store,
      mediaDir: fx.mediaDir,
      getSeam: (name) => {
        if (name === 'modelCatalog') return { list: () => ({ ...fx.catalog, toolModel: liveToolModel }) };
        if (name === 'headlessSkill') {
          return {
            async run(req) {
              capturedReq = req;
              assert.equal(await req.verifyFingerprint(), true);
              liveToolModel = 'custom:img-changed';
              assert.equal(await req.verifyFingerprint(), false);
              liveToolModel = 'custom:img-vision';
              return {
                model: 'custom:img-vision-resolved',
                data: {
                  prompt: 'p',
                  subject: 's',
                  composition: 'c',
                  lighting: 'l',
                  style_tags: ['photo'],
                  negative_hints: '',
                },
              };
            },
          };
        }
        return undefined;
      },
    });
    const res = await service('ws1', { nodeId: 'n1', imagePath: 'assets/hero.png', title: '主图', locale: 'zh' });
    assert.equal('model' in capturedReq, false);
    assert.equal(res.model, 'custom:img-vision-resolved');
  });
});
