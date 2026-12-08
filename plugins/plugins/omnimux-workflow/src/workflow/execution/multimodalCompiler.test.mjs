import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { measurePromptDisplayLength } from '../../shared/graph/promptRefFormat.ts';
import { collectAssignedMediaSlotRefs } from '../../shared/validation/promptTemplate.ts';
import {
  compileMultimodalPrompt,
  MultimodalCompiler,
  formatFriendlyTag,
  inferMaterialType,
  PROMPT_REF_REGEX,
} from './multimodalCompiler.ts';
import { createMaterialGatewayExecutor } from './materialGatewayExecutor.ts';
import { catalogFor, operation, slot } from '../seam/submissionFixtures.mjs';

const captureCatalog = Object.assign({}, catalogFor('text'), {
  defaults: { text: 'capture-text', image: 'capture-image', video: 'capture-video' },
  ...Object.fromEntries(
    ['text', 'image', 'video'].map((type) => [type, [{ id: `capture-${type}`, label: type }]]),
  ),
  models: ['text', 'image', 'video'].map((type) => ({
    id: `capture-${type}`,
    label: type,
    operations: [operation('capture', type, [slot('image'), slot('audio')])],
  })),
});

describe('T05: 多模态执行编译网关 (multimodalCompiler)', () => {
  it('1. Interleaved 多模态切片编译（图文交错结构）', () => {
    const rawPrompt = '开头特写：@ref[node_char:0:hero.png] 随后转场至 @ref[node_bg:1:cyberpunk_city.jpg] 结束画面。';
    const upstreamOutputs = {
      node_char: {
        mediaUrl: 'https://cdn.example.com/hero.png',
        mimeType: 'image/png',
      },
      node_bg: {
        mediaUrl: 'https://cdn.example.com/cyberpunk_city.jpg',
        mimeType: 'image/jpeg',
      },
    };

    const result = compileMultimodalPrompt({
      rawPrompt,
      upstreamOutputs,
      modelContract: {
        supportsInterleaved: true,
      },
    });

    // 验证纯文本清洗（展示文本与字符数同输入框保持一致）
    assert.equal(
      result.cleanedPrompt,
      '开头特写：图片 1 随后转场至 图片 2 结束画面。',
    );
    assert.equal(
      measurePromptDisplayLength(rawPrompt, { locale: 'zh' }),
      Array.from(result.cleanedPrompt).length,
    );

    // 验证 interleavedParts 切片
    assert.ok(Array.isArray(result.interleavedParts), 'interleavedParts 应为数组');
    assert.equal(result.interleavedParts.length, 5);

    assert.deepEqual(result.interleavedParts[0], {
      type: 'text',
      text: '开头特写：',
    });

    assert.equal(result.interleavedParts[1].type, 'image_url');
    assert.equal(result.interleavedParts[1].mediaUrl, 'https://cdn.example.com/hero.png');
    assert.equal(result.interleavedParts[1].sourceNodeId, 'node_char');
    assert.equal(result.interleavedParts[1].slotIndex, 0);
    assert.equal(result.interleavedParts[1].label, 'hero.png');

    assert.deepEqual(result.interleavedParts[2], {
      type: 'text',
      text: ' 随后转场至 ',
    });

    assert.equal(result.interleavedParts[3].type, 'image_url');
    assert.equal(result.interleavedParts[3].mediaUrl, 'https://cdn.example.com/cyberpunk_city.jpg');
    assert.equal(result.interleavedParts[3].sourceNodeId, 'node_bg');
    assert.equal(result.interleavedParts[3].slotIndex, 1);

    assert.deepEqual(result.interleavedParts[4], {
      type: 'text',
      text: ' 结束画面。',
    });

    // 验证 resolvedReferences
    assert.equal(result.resolvedReferences.length, 2);
    assert.equal(result.resolvedReferences[0].sourceNodeId, 'node_char');
    assert.equal(result.resolvedReferences[0].pathOrUrl, 'https://cdn.example.com/hero.png');
    assert.equal(result.resolvedReferences[1].sourceNodeId, 'node_bg');
    assert.equal(result.resolvedReferences[1].pathOrUrl, 'https://cdn.example.com/cyberpunk_city.jpg');
  });

  it('2. 传统模型纯文本清洗与 resolvedReferences 提取', () => {
    const rawPrompt = '生成电影级特写：参考 @ref[node_flux_1:0:character_sheet.png] 的角色形象与着装。';
    const upstreamOutputs = {
      node_flux_1: {
        mediaUrl: '/workspace/assets/character_sheet.png',
        mimeType: 'image/png',
      },
    };

    // 传统模型（例如 Flux / SDXL，不声明 supportsInterleaved）
    const result = compileMultimodalPrompt({
      rawPrompt,
      upstreamOutputs,
      modelContract: {
        supportsInterleaved: false,
      },
    });

    // 语法无污染验证
    assert.equal(result.cleanedPrompt, '生成电影级特写：参考 图片 1 的角色形象与着装。');
    assert.equal(
      measurePromptDisplayLength(rawPrompt, { locale: 'zh' }),
      Array.from(result.cleanedPrompt).length,
    );
    assert.equal(result.interleavedParts, undefined, '传统非交错模型不应附带 interleavedParts');

    // resolvedReferences 提取规范
    assert.equal(result.resolvedReferences.length, 1);
    assert.deepEqual(result.resolvedReferences[0], {
      role: 'reference',
      type: 'image',
      materialType: 'image',
      pathOrUrl: '/workspace/assets/character_sheet.png',
      mediaUrl: '/workspace/assets/character_sheet.png',
      sourceNodeId: 'node_flux_1',
      slotIndex: 0,
      label: 'character_sheet.png',
      mimeType: 'image/png',
    });
  });

  it('3. 混合模态引用（图片 + 音频 + 视频）编译', () => {
    const rawPrompt = '主体参考 @ref[n_img:0:main.png]，运镜参考 @ref[n_vid:1:camera.mp4]，背景音 @ref[n_aud:2:bgm.mp3]。';
    const upstreamOutputs = {
      n_img: { mediaUrl: 'http://assets.local/main.png' },
      n_vid: { mediaUrl: 'http://assets.local/camera.mp4' },
      n_aud: { mediaUrl: 'http://assets.local/bgm.mp3' },
    };

    const result = compileMultimodalPrompt({
      rawPrompt,
      upstreamOutputs,
      modelContract: {
        supportsInterleaved: true,
      },
    });

    // 文本清洗模态标签区分
    assert.equal(
      result.cleanedPrompt,
      '主体参考 图片 1，运镜参考 视频 2，背景音 音频 3。',
    );

    // 验证 resolvedReferences 中三种不同模态的准确识别
    assert.equal(result.resolvedReferences.length, 3);
    assert.equal(result.resolvedReferences[0].type, 'image');
    assert.equal(result.resolvedReferences[0].pathOrUrl, 'http://assets.local/main.png');
    assert.equal(result.resolvedReferences[1].type, 'video');
    assert.equal(result.resolvedReferences[1].pathOrUrl, 'http://assets.local/camera.mp4');
    assert.equal(result.resolvedReferences[2].type, 'audio');
    assert.equal(result.resolvedReferences[2].pathOrUrl, 'http://assets.local/bgm.mp3');

    // 验证交错切片中的对应模态 URL 类型
    const parts = result.interleavedParts || [];
    assert.equal(parts.length, 7);
    assert.equal(parts[1].type, 'image_url');
    assert.equal(parts[3].type, 'video_url');
    assert.equal(parts[5].type, 'audio_url');
  });

  it('4. 缺失素材平滑降级容错（不抛出致命异常）', () => {
    const rawPrompt = '存在素材 @ref[node_ready:0:ready.png] 和缺失素材 @ref[node_missing:1:deleted.png] 以及未连入 @ref[node_ghost:2:ghost.jpg]';
    const upstreamOutputs = {
      node_ready: {
        mediaUrl: 'https://cdn.example.com/ready.png',
      },
      // node_missing 只有空文本没有 mediaUrl
      node_missing: {
        text: 'deleted.png',
      },
      // node_ghost 完全不存在于 upstreamOutputs
    };

    assert.doesNotThrow(() => {
      const result = compileMultimodalPrompt({
        rawPrompt,
        upstreamOutputs,
        modelContract: {
          supportsInterleaved: true,
        },
      });

      // 清洗文本平滑回退
      assert.equal(
        result.cleanedPrompt,
        '存在素材 图片 1 和缺失素材 图片 2 以及未连入 图片 3',
      );

      // resolvedReferences 仅包含真实就绪的素材
      assert.equal(result.resolvedReferences.length, 1);
      assert.equal(result.resolvedReferences[0].sourceNodeId, 'node_ready');

      // interleavedParts 中缺失素材平滑降级为文本切片
      const missingPart = result.interleavedParts?.find(
        (p) => p.type === 'text' && p.text?.includes('图片 2'),
      );
      assert.ok(missingPart, '未就绪素材应平滑降级为纯文本切片');
    });
  });

  it('5. slotState 备用查找（在 upstreamOutputs 缺失时能从卡槽状态恢复）', () => {
    const rawPrompt = '基于 @ref[node_slot_src:0:fallback.png] 生成场景';
    const slotState = {
      modelId: 'test-model',
      operationId: 'op1',
      capacity: 3,
      activeSlots: [
        {
          slotId: 'slot_0',
          slotIndex: 0,
          sourceNodeId: 'node_slot_src',
          materialType: 'image',
          mediaUrl: 'https://cdn.example.com/slot_fallback.png',
          label: 'fallback.png',
        },
      ],
      overflowPool: [],
    };

    const result = compileMultimodalPrompt({
      rawPrompt,
      slotState,
      upstreamOutputs: {},
    });

    assert.equal(result.resolvedReferences.length, 1);
    assert.equal(result.resolvedReferences[0].mediaUrl, 'https://cdn.example.com/slot_fallback.png');
    assert.equal(result.cleanedPrompt, '基于 图片 1 生成场景');
  });

  it('6. MultimodalCompiler 类静态包装与工具函数契约', () => {
    assert.equal(inferMaterialType('test.png'), 'image');
    assert.equal(inferMaterialType('clip.mp4'), 'video');
    assert.equal(inferMaterialType('song.wav'), 'audio');
    assert.equal(formatFriendlyTag('image', 'photo.jpg', 0), '图片 1');
    assert.equal(formatFriendlyTag('video', 'movie.mp4', 0), '视频 1');
    assert.equal(formatFriendlyTag('audio', 'voice.mp3', 0), '音频 1');
    assert.equal(formatFriendlyTag('image', 'photo.jpg'), '图片');

    const payload = MultimodalCompiler.compile({
      rawPrompt: '参考 @ref[n1:0:a.png]',
      upstreamOutputs: { n1: { mediaUrl: 'https://test/a.png' } },
    });
    assert.equal(payload.cleanedPrompt, '参考 图片 1');
    assert.equal(payload.resolvedReferences.length, 1);
  });

  it('7. 集成调度：materialGatewayExecutor 运行时自动触发编译并注入 cleanedPrompt 与 references', async () => {
    /** @type {any[]} */
    const submissions = [];
    const mockGateway = {
      submit: async (req) => {
        submissions.push(req);
        return { taskId: 't_t05_integ', mode: 'stub' };
      },
      awaitTask: async () => ({ url: '/tmp/out_t05.png' }),
      capabilities: async () => captureCatalog,
      mode: 'mock',
    };

    const executor = createMaterialGatewayExecutor({ gateway: mockGateway });

    const upstreamOutputs = new Map();
    upstreamOutputs.set('node_char_input', {
      text: 'character.png',
      mediaAssets: [
        {
          type: 'image',
          url: 'https://cdn.example.com/character.png',
        },
      ],
    });

    const mockCtx = {
      upstreamOutputs,
      signal: new AbortController().signal,
      mediaDir: '/tmp/workflow/media/executions/e_t05',
    };

    await executor.execute(
      {
        id: 'gen-node-t05',
        type: 'material',
        data: {
          materialType: 'image',
          prompt: '根据 @ref[node_char_input:0:character.png] 的外观生成机甲战士',
        },
      },
      mockCtx,
    );

    assert.equal(submissions.length, 1);
    const req = submissions[0];
    assert.equal(req.capability, 'image');
    // 验证 prompt 已经被清洗为自然文本标签，脏语法被完全清除
    assert.equal(req.prompt, '根据 图片 1 的外观生成机甲战士');
    // 验证 references 正确填充
    assert.ok(Array.isArray(req.references), 'references 应为数组');
    assert.equal(req.references.length, 1);
    assert.equal(req.references[0].pathOrUrl, 'https://cdn.example.com/character.png');
    assert.equal(req.references[0].sourceNodeId, 'node_char_input');
  });

  it('8. Issue #710: 槽位化提示词 @图片1/@视频1 编译出确定顺序 references 与交错 interleavedParts', () => {
    const result = compileMultimodalPrompt({
      rawPrompt: '让 @图片1 与 @img2 站在雨中，动作参考 @视频1，并混入 @ref[legacy_1:0:bg.png]。',
      assignedReferences: [
        { mediaType: 'image', index: 1, sourceNodeId: 'n_img1', label: 'hero.png', url: 'https://cdn.example.com/hero.png', mimeType: 'image/png' },
        { mediaType: 'image', index: 2, sourceNodeId: 'n_img2', label: 'prop.png', url: 'https://cdn.example.com/prop.png', mimeType: 'image/png' },
        { mediaType: 'video', index: 1, sourceNodeId: 'n_vid1', label: 'move.mp4', url: 'https://cdn.example.com/move.mp4', mimeType: 'video/mp4' },
      ],
      upstreamOutputs: {
        legacy_1: { mediaUrl: 'https://cdn.example.com/bg.png', mimeType: 'image/png' },
      },
      modelContract: { supportsInterleaved: true },
    });

    assert.equal(result.templateValidation?.valid, true);
    assert.equal(
      result.cleanedPrompt,
      '让 @图片1 与 @image2 站在雨中，动作参考 @视频1，并混入 图片 1。',
    );
    const longMixedPrompt = '结合 @ref[n_img1:2:分镜2关键帧_双人偶教学互动场景特写图.png] 与 @ref[n_vid1:-2:运镜参考视频片段.mp4]';
    const longMixedAssigned = [
      { mediaType: 'image', index: 1, sourceNodeId: 'n_img1', label: '分镜2关键帧_双人偶教学互动场景特写图.png', url: 'https://cdn.example.com/hero.png', mimeType: 'image/png' },
      { mediaType: 'video', index: 1, sourceNodeId: 'n_vid1', label: '运镜参考视频片段.mp4', url: 'https://cdn.example.com/move.mp4', mimeType: 'video/mp4' },
    ];
    const longCompiled = compileMultimodalPrompt({
      rawPrompt: longMixedPrompt,
      assignedReferences: longMixedAssigned,
    });
    assert.equal(longCompiled.cleanedPrompt, '结合 图片 1 与 视频 1');
    assert.equal(
      measurePromptDisplayLength(longMixedPrompt, {
        locale: 'zh',
        references: longMixedAssigned.map((r) => ({ nodeId: r.sourceNodeId, materialType: r.mediaType, slotIndex: r.index - 1 })),
      }),
      Array.from(longCompiled.cleanedPrompt).length,
    );
    assert.deepEqual(
      result.resolvedReferences.map((item) => ({ type: item.type, slotIndex: item.slotIndex, pathOrUrl: item.pathOrUrl })),
      [
        { type: 'image', slotIndex: 0, pathOrUrl: 'https://cdn.example.com/hero.png' },
        { type: 'image', slotIndex: 1, pathOrUrl: 'https://cdn.example.com/prop.png' },
        { type: 'video', slotIndex: 0, pathOrUrl: 'https://cdn.example.com/move.mp4' },
        { type: 'image', slotIndex: 0, pathOrUrl: 'https://cdn.example.com/bg.png' },
      ],
    );
    assert.equal(result.interleavedParts?.filter((p) => p.type !== 'text').length, 4);

    // 混用指向同一资产的 @ref[...] 与 @图片1 时 resolvedReferences 自动去重
    const deduped = compileMultimodalPrompt({
      rawPrompt: '@ref[n_img1:0:hero.png] 与 @图片1 协同构图',
      assignedReferences: [
        { mediaType: 'image', index: 1, sourceNodeId: 'n_img1', label: 'hero.png', url: 'https://cdn.example.com/hero.png', mimeType: 'image/png' },
      ],
      upstreamOutputs: {
        n_img1: { mediaUrl: 'https://cdn.example.com/hero.png', mimeType: 'image/png' },
      },
    });
    assert.equal(deduped.resolvedReferences.length, 1);
  });

  it('9. Issue #710: materialGatewayExecutor 对未填【】与越界 @视频2 在 gateway.submit 前阻断，并放行【mock 生成结果】', async () => {
    let submitCount = 0;
    const mockGateway = {
      submit: async () => {
        submitCount += 1;
        return { taskId: 't_ok', mode: 'stub' };
      },
      awaitTask: async () => ({ url: '/tmp/out.mp4' }),
      capabilities: async () => catalogFor('video', 'v', [
        operation('video_multi_ref', 'video', [
          slot('image', 'reference', 0, 4, 'reference_images'),
          slot('video', 'reference', 0, 2, 'reference_videos'),
        ]),
      ]),
      mode: 'mock',
    };

    const executor = createMaterialGatewayExecutor({ gateway: mockGateway });
    const baseCtx = {
      upstreamOutputs: new Map([
        ['up_img', { mediaAssets: [{ type: 'image', url: 'https://cdn.example.com/1.png' }] }],
      ]),
      signal: new AbortController().signal,
      mediaDir: '/tmp/workflow/media/executions/e_710',
    };

    await assert.rejects(
      () => executor.execute(
        {
          id: 'vid_placeholder',
          type: 'material',
          data: {
            materialType: 'video',
            params: { model: 'v', operation: 'video_multi_ref' },
            prompt: '让 @图片1 完成【未填动作】',
          },
        },
        baseCtx,
      ),
      /未填写占位符 【未填动作】/,
    );
    assert.equal(submitCount, 0);

    await assert.rejects(
      () => executor.execute(
        {
          id: 'vid_missing_slot',
          type: 'material',
          data: {
            materialType: 'video',
            params: { model: 'v', operation: 'video_multi_ref' },
            prompt: '让 @图片1 结合 @视频1 运动',
          },
        },
        baseCtx,
      ),
      /未连接参考视频/,
    );
    assert.equal(submitCount, 0);

    // 上游 mock 生成文本中的【mock 生成结果】哨兵不阻断下游执行
    const mockTextCtx = {
      upstreamOutputs: new Map([
        ['up_txt', { text: '【mock 生成结果】这是 omnimux-workflow mock 网关的文本输出' }],
        ['up_img', { mediaAssets: [{ type: 'image', url: 'https://cdn.example.com/1.png' }] }],
      ]),
      signal: new AbortController().signal,
      mediaDir: '/tmp/workflow/media/executions/e_710_ok',
    };
    await executor.execute(
      {
        id: 'vid_mock_upstream_ok',
        type: 'material',
        data: {
          materialType: 'video',
          params: { model: 'v', operation: 'video_multi_ref' },
          prompt: '结合 @图片1 推进镜头',
        },
      },
      mockTextCtx,
    );
    assert.equal(submitCount, 1);
  });

  it('10. 混排 [image, video, video] 时 globalIndex 从左往右连续编号为 图片 1、视频 2、视频 3，与展示计数 1:1 对齐', () => {
    const assigned = collectAssignedMediaSlotRefs([
      { type: 'image', sourceNodeId: 'img-1', label: '造型拼接.png', url: 'https://cdn.example.com/a.png' },
      { type: 'video', sourceNodeId: 'vid-2', label: '转场运镜.mp4', url: 'https://cdn.example.com/b.mp4' },
      { type: 'video', sourceNodeId: 'vid-3', label: '舞蹈特写.mp4', url: 'https://cdn.example.com/c.mp4' },
    ]);
    assert.deepEqual(
      assigned.map((item) => ({ nodeId: item.sourceNodeId, index: item.index, globalIndex: item.globalIndex })),
      [
        { nodeId: 'img-1', index: 1, globalIndex: 1 },
        { nodeId: 'vid-2', index: 1, globalIndex: 2 },
        { nodeId: 'vid-3', index: 2, globalIndex: 3 },
      ],
    );

    const rawPrompt = '以 @ref[vid-2:1:转场运镜.mp4] 开场，参考 @ref[img-1:0:造型拼接.png] 过渡至 @ref[vid-3:2:舞蹈特写.mp4]';
    const compiled = compileMultimodalPrompt({
      rawPrompt,
      assignedReferences: assigned,
      upstreamOutputs: {
        'img-1': { mediaUrl: 'https://cdn.example.com/a.png', mimeType: 'image/png' },
        'vid-2': { mediaUrl: 'https://cdn.example.com/b.mp4', mimeType: 'video/mp4' },
        'vid-3': { mediaUrl: 'https://cdn.example.com/c.mp4', mimeType: 'video/mp4' },
      },
    });
    assert.equal(compiled.cleanedPrompt, '以 视频 2 开场，参考 图片 1 过渡至 视频 3');
    assert.equal(
      measurePromptDisplayLength(rawPrompt, {
        references: assigned.map((item) => ({
          nodeId: item.sourceNodeId,
          materialType: item.mediaType,
          slotIndex: (item.globalIndex ?? item.index) - 1,
        })),
        locale: 'zh',
      }),
      Array.from(compiled.cleanedPrompt).length,
    );

    // 混用 @视频1 与位于全局 2 号槽位的 @ref[vid-2:...] 时 resolvedReferences 保持唯一不重复
    const dedupMixed = compileMultimodalPrompt({
      rawPrompt: '@ref[vid-2:1:转场运镜.mp4] 与 @视频1 同步节拍',
      assignedReferences: assigned,
      upstreamOutputs: {
        'img-1': { mediaUrl: 'https://cdn.example.com/a.png', mimeType: 'image/png' },
        'vid-2': { mediaUrl: 'https://cdn.example.com/b.mp4', mimeType: 'video/mp4' },
        'vid-3': { mediaUrl: 'https://cdn.example.com/c.mp4', mimeType: 'video/mp4' },
      },
    });
    assert.equal(dedupMixed.resolvedReferences.length, 1);
  });

  it('11. 非 snapshot 路径 collectLegacyMaterialSlotInputs 在 strip 先连视频后连图时按 UI 从左到右顺序编译为 图片 1 / 视频 2', async () => {
    const submissions = [];
    const mockGateway = {
      submit: async (req) => {
        submissions.push(req);
        return { taskId: 't_strip_legacy', mode: 'stub' };
      },
      awaitTask: async () => ({ url: '/tmp/out_strip.mp4' }),
      capabilities: async () => ({
        ...catalogFor('video', 'v-strip', [
          operation('video_multi_ref', 'video', [
            slot('image', 'reference', 0, 4, 'reference_images'),
            slot('video', 'reference', 0, 2, 'reference_videos'),
          ]),
        ]),
        defaults: { video: 'v-strip' },
      }),
      mode: 'mock',
    };

    const executor = createMaterialGatewayExecutor({ gateway: mockGateway });
    await executor.execute(
      {
        id: 'gen-strip-legacy',
        type: 'material',
        data: {
          materialType: 'video',
          inputBindingVersion: 1,
          params: { model: 'v-strip', operation: 'video_multi_ref' },
          slotBindings: {
            reference_videos: [{ edgeId: 'e-vid', sourceNodeId: 'vid-1', role: 'reference', pinned: true, ordinal: 0 }],
            reference_images: [{ edgeId: 'e-img', sourceNodeId: 'img-1', role: 'reference', pinned: true, ordinal: 1 }],
          },
          prompt: '先看 @ref[img-1:0:hero.png] 再接 @ref[vid-1:1:clip.mp4]',
        },
      },
      {
        upstreamBindings: [
          { edgeId: 'e-vid', sourceNodeId: 'vid-1', role: 'reference', targetSlot: 'reference_videos', ordinal: 0, output: { mediaAssets: [{ type: 'video', url: 'https://cdn.example.com/clip.mp4' }] } },
          { edgeId: 'e-img', sourceNodeId: 'img-1', role: 'reference', targetSlot: 'reference_images', ordinal: 1, output: { mediaAssets: [{ type: 'image', url: 'https://cdn.example.com/hero.png' }] } },
        ],
        upstreamOutputs: new Map([
          ['vid-1', { mediaAssets: [{ type: 'video', url: 'https://cdn.example.com/clip.mp4' }] }],
          ['img-1', { mediaAssets: [{ type: 'image', url: 'https://cdn.example.com/hero.png' }] }],
        ]),
        signal: new AbortController().signal,
        mediaDir: '/tmp/workflow/media/executions/e_strip_legacy',
      },
    );

    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].prompt, '先看 图片 1 再接 视频 2');
  });
});
