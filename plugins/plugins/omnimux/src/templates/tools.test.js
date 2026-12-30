import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  queryCreativeTemplates,
  getCreativeTemplateDetail,
  mountTemplatesTools,
} from './tools.js';

const HOST_EXEC = { callId: 'call_host', signal: null };

function assertLossless(value, seen = new Set()) {
  if (value === undefined) throw new Error('value is not lossless JSON');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number') {
    assert.equal(Number.isFinite(value), true);
    return;
  }
  assert.equal(typeof value, 'object');
  assert.equal(seen.has(value), false);
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) assertLossless(item, seen);
    return;
  }
  for (const key of Object.keys(value)) assertLossless(value[key], seen);
}

test('queryCreativeTemplates: 模糊检索与分类平台过滤', () => {
  // 1. 无参数返回列表
  const allRes = queryCreativeTemplates({ limit: 5 });
  assert.ok(allRes.total >= 400, '总模板数应不少于 400 套');
  assert.equal(allRes.items.length, 5);

  // 2. 按分类过滤 (hook-intro)
  const hookRes = queryCreativeTemplates({ category: 'hook-intro', limit: 20 });
  assert.ok(hookRes.items.length > 0);
  for (const item of hookRes.items) {
    assert.ok(
      item.categorySlug === 'hook-intro' || String(item.categorySlug).includes('hook'),
      `分类必须匹配 hook-intro: ${item.categorySlug}`
    );
    assert.ok(item.title, '必须包含标题');
    assert.ok(item.promptSummary !== undefined, '必须包含 promptSummary');
  }

  // 3. 按平台过滤 (creatify)
  const creatifyRes = queryCreativeTemplates({ platform: 'creatify', limit: 10 });
  assert.ok(creatifyRes.items.length > 0);
  for (const item of creatifyRes.items) {
    assert.equal(item.sourcePlatform, 'creatify');
  }

  // 4. 按关键词模糊检索 (3D)
  const queryRes = queryCreativeTemplates({ query: '3D', limit: 10 });
  assert.ok(queryRes.items.length > 0);

  for (const page of [allRes, hookRes, creatifyRes, queryRes]) {
    assertLossless(page);
    for (const item of page.items) {
      if (Object.hasOwn(item, 'workflowSummary')) {
        assert.notEqual(item.workflowSummary, undefined);
      }
    }
  }
});

test('getCreativeTemplateDetail: 调阅模板完整分镜提示词与工作流元数据', () => {
  // 检索包含工作流的 Creatify 模板
  const searchRes = queryCreativeTemplates({ platform: 'creatify', limit: 5 });
  const targetId = searchRes.items[0].id;

  const detail = getCreativeTemplateDetail(targetId);
  assert.ok(detail, `必须能找到模板: ${targetId}`);
  assert.equal(detail.id, targetId);
  assert.ok(detail.prompt, '必须包含分镜提示词 Prompt');
  assert.ok(typeof detail.prompt === 'string');

  // 若为包含 workflow 的模板，验证结构完整性
  if (detail.workflow) {
    assert.ok(typeof detail.workflow === 'object');
    assert.ok(detail.workflow.nodeCount > 0);
  }

  // 验证未匹配时返回 null
  assert.equal(getCreativeTemplateDetail('non_existent_id'), null);
});

test('mountTemplatesTools: 注册工具契约与 execute 回调', async () => {
  const registered = [];
  const fakeCtx = {
    tools: {
      register: (toolSpec) => registered.push(toolSpec),
    },
  };

  mountTemplatesTools(fakeCtx);
  assert.equal(registered.length, 2, '必须注册 2 个智能体工具');

  const searchTool = registered.find((t) => t.name === 'omnimux_creative_templates_search');
  const getTool = registered.find((t) => t.name === 'omnimux_creative_template_get');
  assert.ok(searchTool);
  assert.ok(getTool);

  // 宿主签名：execute(args, exec)。第一个参数是模型参数，不是 callId。
  const searchOut = await searchTool.execute({ query: 'app', limit: 3 }, HOST_EXEC);
  assert.equal(searchOut.ok, true);
  assert.ok(searchOut.items.length > 0);
  assertLossless(searchOut);

  const categoryOut = await searchTool.execute({ category: 'apps-software', limit: 10 }, HOST_EXEC);
  assert.equal(categoryOut.ok, true);
  assert.ok(categoryOut.items.length > 0);
  assertLossless(categoryOut);

  const unfilteredOut = await searchTool.execute({}, HOST_EXEC);
  assert.equal(unfilteredOut.ok, true);
  assertLossless(unfilteredOut);

  const vectorOut = await searchTool.execute({ query: '二维矢量卡通', limit: 5 }, HOST_EXEC);
  assert.equal(vectorOut.ok, true);
  assert.equal(vectorOut.items[0].title, '二维矢量卡通');
  assertLossless(vectorOut);

  const getOut = await getTool.execute(
    { id: 'tpl-creatify-d3c96788-1379-42f8-842f-64fc2035f365' },
    HOST_EXEC,
  );
  assert.equal(getOut.ok, true);
  assert.equal(getOut.template.title, '二维矢量卡通');
  assertLossless(getOut);

  const missingOut = await getTool.execute({}, HOST_EXEC);
  assert.equal(missingOut.ok, false);
  assert.equal(missingOut.error, 'Missing required parameter: id');

  const notFoundOut = await getTool.execute({ id: 'tpl-missing-999' }, HOST_EXEC);
  assert.equal(notFoundOut.ok, false);
  assert.equal(notFoundOut.retryable, true);
  assert.ok(notFoundOut.remediation);

  const badLimitOut = await searchTool.execute({ limit: 99 }, HOST_EXEC);
  assert.equal(badLimitOut.ok, false);
  assert.equal(badLimitOut.error, 'invalid-limit');
  assert.equal(badLimitOut.retryable, true);
});

test('queryCreativeTemplates: 双语索引 promptZh/descZh、详情字段与零命中 facets', () => {
  // Matches Chinese promptZh on pippit template whose English prompt says "Hydra Mist Face Spray"
  const sprayRes = queryCreativeTemplates({ query: '护肤喷雾开场', limit: 10 });
  assert.ok(sprayRes.total > 0, '应通过中文双语检索命中开场喷雾模板');
  assert.equal(Object.hasOwn(sprayRes.items[0], 'promptZhSummary'), false, '默认摘要合同不额外扩展字段');
  assert.equal(Object.hasOwn(sprayRes.items[0], 'thumbnailUrl'), false, '默认摘要合同不附加 thumbnailUrl');
  const sprayWithZh = queryCreativeTemplates({ query: '护肤喷雾开场', limit: 10, includeZhSummary: true });
  assert.ok(sprayWithZh.items[0].promptZhSummary, 'includeZhSummary=true 时应包含 promptZhSummary');
  assert.ok(sprayWithZh.items[0].thumbnailUrl, 'includeZhSummary=true 时应包含 thumbnailUrl');

  // Matches featured app via descZh/titleEn/bilingual synonyms
  const saasRes = queryCreativeTemplates({ query: 'SaaS软件录屏演示', limit: 10 });
  assert.ok(saasRes.total > 0);
  assert.ok(saasRes.items.some((it) => it.isApp && it.id === 'app-creatify-app-demo'));

  // Detail returns promptZh, videoVariants, and manifest
  const regularDetail = getCreativeTemplateDetail('tpl-pippit-pippit-marketing-agent-01-mksg_4098107267844');
  assert.ok(regularDetail?.promptZh);
  assert.ok(Array.isArray(regularDetail?.videoVariants) && regularDetail.videoVariants.length > 0);

  const appDetail = getCreativeTemplateDetail('app-creatify-app-demo');
  assert.ok(appDetail?.manifest && typeof appDetail.manifest === 'object');
  assert.ok(appDetail?.description);

  // Zero-hit query attaches facets
  const zeroRes = queryCreativeTemplates({ query: 'zzzz-unmatchable-template-token-987654' });
  assert.equal(zeroRes.total, 0);
  assert.ok(zeroRes.facets?.categories?.length >= 5);
  assert.ok(zeroRes.facets?.platforms?.length >= 2);
  assertLossless(zeroRes);
});
