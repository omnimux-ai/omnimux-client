import { createCompatTestCatalog } from '../../../../../../shared/validation/compatTestCatalog.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildVideoParameterSelection } from './videoParameterSelection.ts';

// 2026-10-21 网关对账 #3516：H3/ComfyUI 专线下架后，线路收窄契约用合成线路固定，
// 避免依赖已删除的真实模型行。线路只挂在目录行（`catalog.models[].channelGroups`）上——
// 与运行期中枢目录到达画布的路径完全一致。
const LINE_MODEL = 'line-fixture-video';

const resolution = (defaultValue) => ({ options: [{value:'480p'},{value:'720p'},{value:'1080p'}], defaultValue });
const a = { id:'a', label:'A', parameters:{resolution:resolution('720p'),duration:{options:[{value:5},{value:10}],defaultValue:5}} };
const b = { id:'b', label:'B', parameters:{resolution:resolution('1080p'),duration:{options:[{value:5},{value:10}],defaultValue:10}} };
const catalog = { video:[a,b], models:[a,b].map(m => ({...m,operations:[
  {id:'text_to_video',listed:true,output:{type:'video'},inputs:[]},
  {id:'first_frame',listed:true,output:{type:'video'},inputs:[{slot:'first_frame',type:'image',source:'upstream_edge',min:1,max:1}],parameters:{resolution:resolution('720p')}},
]})) };
const transition = (params, targetModelItem, extra={}) => buildVideoParameterSelection({params,currentModelItem:catalog.video.find(m=>m.id===params.model),targetModelItem,catalog,...extra});

test('explicit target selection recovers unknown current model without borrowing fallback controls', () => {
  const result = transition({model:'missing',resolution:'480p'},b,{explicitModelSelection:true,currentModelItem:a});
  assert.equal(result.params.model,'b'); assert.equal(result.params.resolution,'1080p');
  assert.equal(result.parameterSelections.byModel.a,undefined);
});

test('unsupported required field is omitted without an impossible setting error', () => {
  const target = {...b,parameters:{...b.parameters,sound:{supported:false,required:true,defaultValue:false}}};
  const result=transition({model:'a',sound:true},target);
  assert.equal(result.params.sound,undefined); assert.deepEqual(result.errors,[]);
});

test('removed schema controls are dropped but creative content survives', () => {
  const result = transition({model:'a',operation:'text_to_video',seed:7,sound:true,negativePrompt:'keep'},b);
  assert.equal(result.params.seed,undefined); assert.equal(result.params.sound,undefined); assert.equal(result.params.negativePrompt,'keep');
});
test('malformed history is ignored without crashing', () => {
  for (const parameterSelections of [{version:1}, {version:1,byModel:null}, {version:1,byModel:{b:null}}, {version:1,byModel:{b:{lastOperationId:'text_to_video',byOperation:null}}}]) {
    const result = transition({model:'a',operation:'text_to_video'},b,{parameterSelections});
    assert.equal(result.params.resolution,'1080p');
  }
});
test('unresolved current model cannot be migrated through a fallback model item', () => {
  const params = {model:'missing',operation:'text_to_video',resolution:'480p'};
  const result = buildVideoParameterSelection({params,currentModelItem:a,targetModelItem:a,catalog});
  assert.deepEqual(result.params,params); assert.equal(result.parameterSelections,undefined);
});

test('first visit uses target defaults; returning restores current branch, not another model', () => {
  const old = {model:'a',operation:'text_to_video',resolution:'480p',duration:5,prompt:'keep',firstFrameUrl:'https://example.test/a.png'};
  const next = transition(old,b,{routing:{allowedGroups:['channel-b']}});
  assert.equal(next.params.resolution,'1080p'); assert.equal(next.params.duration,10);
  assert.deepEqual(next.params.routing,{allowedGroups:['channel-b']});
  assert.equal(next.params.prompt,'keep'); assert.equal(next.params.firstFrameUrl,old.firstFrameUrl);
  assert.equal(next.params.parameterSelections,undefined);
  const back = transition({...next.params,resolution:'720p'},a,{parameterSelections:next.parameterSelections});
  assert.equal(back.params.resolution,'480p');
  assert.equal(back.parameterSelections.byModel.b.byOperation.text_to_video.resolution,'720p');
  assert.equal(next.parameterSelections.byModel.b.byOperation.text_to_video.resolution,'1080p');
});
test('modes remember their own controls and last explicit mode across model roundtrip', () => {
  const image = { nodeId: 'img-1', materialType: 'image', hasMedia: true, availability: 'ready', url: 'https://example.test/1.png' };
  const first = transition({model:'a',operation:'text_to_video',resolution:'1080p'},a,{nextOperationId:'first_frame',upstreams:[image]});
  assert.equal(first.params.resolution,'720p');
  const other = transition({...first.params,resolution:'480p'},b,{parameterSelections:first.parameterSelections,upstreams:[image]});
  const back = transition(other.params,a,{parameterSelections:other.parameterSelections,upstreams:[image]});
  assert.equal(back.params.operation,'first_frame'); assert.equal(back.params.resolution,'480p');
  const text = transition(back.params,a,{parameterSelections:back.parameterSelections,nextOperationId:'text_to_video'});
  assert.equal(text.params.resolution,'1080p');
});
test('legacy invalid resolution is corrected visibly, migrates current branch only and is idempotent', () => {
  const target = {...a,parameters:{resolution:{options:[{value:'720p'}],defaultValue:'720p'}}};
  const currentCatalog = {...catalog,video:[target],models:[{...catalog.models[0],...target}]};
  const result = buildVideoParameterSelection({params:{model:'a',operation:'text_to_video',resolution:'480p'},currentModelItem:target,targetModelItem:target,catalog:currentCatalog});
  assert.equal(result.params.resolution,'720p'); assert.match(result.notices.join(' '),/480p/);
  assert.deepEqual(Object.keys(result.parameterSelections.byModel),['a']);
  const again = buildVideoParameterSelection({...result,currentModelItem:target,targetModelItem:target,catalog:currentCatalog});
  assert.deepEqual(again.params,result.params); assert.deepEqual(again.parameterSelections,result.parameterSelections); assert.deepEqual(again.notices,[]);
});
test('required field without valid explicit default blocks instead of choosing first expensive option', () => {
  const target = {...b,parameters:{resolution:{required:true,options:[{value:'4k'}]}}};
  const result = transition({model:'a',operation:'text_to_video'},target);
  assert.equal(result.params.resolution,undefined); assert.ok(result.errors.length > 0);
});
test('unknown model or unavailable catalog cannot write guessed defaults/history', () => {
  const params = {model:'missing',resolution:'480p',operation:'unknown'};
  const result = buildVideoParameterSelection({params,catalog:null});
  assert.deepEqual(result.params,params); assert.equal(result.parameterSelections,undefined); assert.ok(result.errors.length);
});
test('unknown explicit mode falls back to the default operation (Epic #63 R3)', () => {
  const result = transition({model:'a',operation:'unknown',resolution:'480p'},a);
  assert.equal(result.params.operation,'text_to_video');

  const firstFrameOnly = { ...catalog.models[1], operations: [catalog.models[1].operations[1]] };
  const storedControls = { resolution: '480p', duration: 5 };
  const switchWithTargetHistory = (history) => transition({ model: 'a', operation: 'unknown' }, b, {
    catalog: { ...catalog, models: [catalog.models[0], firstFrameOnly] },
    upstreams: [{ nodeId: 'ref', materialType: 'image', hasMedia: true, availability: 'ready', url: 'https://example.test/ref.png' }],
    parameterSelections: { version: 1, byModel: { b: history } },
  });
  const restored = switchWithTargetHistory({
    lastOperationId: 'first_frame', byOperation: { first_frame: storedControls },
  });
  assert.equal(restored.params.model, 'b');
  assert.equal(restored.params.operation, 'first_frame');
  assert.equal(restored.params.resolution, '480p');
  assert.equal(restored.params.duration, 5);
  assert.deepEqual(restored.errors, []);

  const next = switchWithTargetHistory({
    lastOperationId: 'text_to_video', byOperation: { text_to_video: storedControls },
  });
  assert.equal(next.params.model, 'b');
  assert.equal(next.params.operation, 'first_frame');
  assert.equal(next.params.resolution, '720p');
  assert.equal(next.params.duration, 10);
  assert.equal(next.parameterSelections.byModel.b.lastOperationId, 'first_frame');
  assert.deepEqual(next.errors, []);
});
test('schema controls do not capture prompt/media/routing and non-scalar runtime values', () => {
  const result = transition({model:'a',operation:'text_to_video',resolution:'480p',prompt:'keep',routing:{allowedGroups:['a']},firstFrameUrl:'https://example.test/a'},b);
  assert.deepEqual(Object.keys(result.parameterSelections.byModel.a.byOperation.text_to_video).sort(),['duration','resolution']);
});

test('operation adapts to line constraints when preferred operation is not supported by target channel group', () => {
  const currentModel = { id: LINE_MODEL, label: 'Line fixture', parameters: { resolution: resolution('720p') } };
  const restrictedModel = {
    id: LINE_MODEL, label: 'Line fixture', parameters: { resolution: resolution('720p') },
    // 目录行：该模型只被这条线路服务，且这条线路只支持口型操作。
    channelGroups: [{
      id: 'lipsync', label: '合成口型线路', enabled: true,
      constraints: { operations: ['digital_human'] },
    }],
    operations: [
      { id: 'first_frame', listed: true, output: { type: 'video' }, inputs: [{ slot: 'first_frame', type: 'image', source: 'upstream_edge', min: 1, max: 1 }] },
      { id: 'digital_human', listed: true, output: { type: 'video' }, inputs: [{ slot: 'character', type: 'image', source: 'upstream_edge', min: 1, max: 1 }, { slot: 'driving_audio', type: 'audio', source: 'upstream_edge', min: 1, max: 1 }] },
    ],
  };
  const currentParams = { model: LINE_MODEL, operation: 'first_frame', resolution: '720p' };
  const result = buildVideoParameterSelection({
    params: currentParams,
    currentModelItem: currentModel,
    targetModelItem: restrictedModel,
    catalog: { video: [restrictedModel], models: [restrictedModel] },
    routing: { allowedGroups: ['lipsync'] },
  });
  assert.equal(result.params.operation, 'digital_human');
  assert.deepEqual(result.errors, []);
});

test('a line narrows the operation list and keeps hidden parameters from resurfacing', () => {
  {
    const operation = (id) => ({
      id, listed: true, output: { type: 'video' },
      inputs: [{ slot: 'prompt', type: 'text', source: 'node_field', min: 0, max: 1 }],
      // The operation republishes the control the line refuses; the panel must not read it back.
      parameters: { resolution: { options: [{ value: '768P' }, { value: '2K' }], defaultValue: '2K' } },
    });
    const lineModel = {
      id: LINE_MODEL, label: 'Line fixture',
      // 目录行：该线路只支持多参考视频，且不暴露清晰度控件。
      channelGroups: [{
        id: 'comfyui', label: '合成收窄线路', enabled: true,
        constraints: {
          operations: ['video_multi_ref'],
          parameters: { resolution: { supported: false } },
        },
      }],
      parameters: {
        resolution: { options: [{ value: '768P' }, { value: '2K' }], defaultValue: '2K' },
        duration: { options: [{ value: 5 }, { value: 10 }], defaultValue: 10 },
      },
      operations: [operation('text_to_video'), operation('video_multi_ref')],
    };
    const catalog = { video: [lineModel], models: [lineModel] };

    const narrowed = buildVideoParameterSelection({
      currentModelItem: lineModel, targetModelItem: lineModel, catalog,
      params: { model: LINE_MODEL, operation: 'text_to_video', resolution: '2K', duration: 5 },
      routing: { channelGroupId: 'comfyui', allowedGroups: ['comfyui'] },
    });
    assert.equal(narrowed.params.operation, 'video_multi_ref');
    assert.equal(narrowed.params.resolution, undefined);
    // 模式被渠道收敛到唯一允许项，时长回到该模式的模型默认值（10s），不是用户上一次的 5s。
    assert.equal(narrowed.params.duration, 10);
    assert.deepEqual(narrowed.notices.filter((notice) => notice.includes('清晰度')), []);

    const open = buildVideoParameterSelection({
      currentModelItem: lineModel, targetModelItem: lineModel, catalog,
      params: { model: LINE_MODEL, operation: 'text_to_video', resolution: '2K', duration: 5 },
    });
    assert.equal(open.params.operation, 'text_to_video');
    assert.equal(open.params.resolution, '2K');
  }
});



test('legacy controls without an operation are preserved instead of reset to defaults', () => {
  const legacyModel = {
    id: 'legacy-video', label: 'Legacy video',
    parameters: {
      aspectRatio: { options: [{ value: '16:9' }, { value: '9:16' }], defaultValue: '16:9' },
      duration: { options: [{ value: 5 }, { value: 8 }], defaultValue: 5 },
    },
    operations: [{ id: 'text_to_video', listed: true, output: { type: 'video' }, inputs: [] }],
  };
  const legacyCatalog = { video: [legacyModel], models: [legacyModel] };
  const params = {
    model: 'legacy-video', mode: 'first_frame', aspectRatio: '9:16', duration: 8,
    pendingVideoParamAdjustment: { suggestedParams: { duration: 5 }, originalParams: { duration: 8 }, notices: [] },
  };
  const result = buildVideoParameterSelection({
    params,
    currentModelItem: legacyModel, targetModelItem: legacyModel, catalog: legacyCatalog,
  });
  assert.equal(result.params.operation, 'text_to_video');
  assert.equal(result.params.aspectRatio, '9:16');
  assert.equal(result.params.duration, 8);
  assert.equal(result.params.mode, 'first_frame');
  assert.equal(Object.hasOwn(result.params, 'pendingVideoParamAdjustment'), false);
  assert.deepEqual(result.parameterSelections.byModel['legacy-video'].byOperation.text_to_video, {
    aspectRatio: '9:16', duration: 8,
  });
});

test('switching to Seedance edit applies the declared operation schema', () => {
  const catalog = createCompatTestCatalog();
  const seedanceCatalog = {
    ...catalog,
    models: [
      ...catalog.models,
      {
        id: 'seedance-2.5',
        label: 'Seedance 2.5',
        family: 'seedance',
        listed: true,
        listedOperations: ['seedance-2.5#video_multi_ref', 'seedance-2.5#video_edit'],
        operations: [
          {
            id: 'video_multi_ref', label: '多参考', listed: true,
            output: { type: 'video' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 0, max: 1 }],
          },
          {
            id: 'video_edit', label: '编辑', listed: true,
            output: { type: 'video' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 0, max: 1 }],
            parameters: {
              aspectRatio: { options: [{ value: 'adaptive', label: '自适应' }], defaultValue: 'adaptive' },
              duration: { options: [{ value: -1, label: '自动' }], defaultValue: -1, allowAuto: true },
              referenceTaskType: { options: [{ value: 'edit', label: '编辑' }], defaultValue: 'edit' },
              seed: { type: 'integer', range: { min: 0, max: 9 } },
            },
          },
        ],
      },
    ],
  };
  const oldParams = {
    model: 'seedance-2.5', operation: 'video_multi_ref', duration: 5,
    aspectRatio: '16:9', referenceTaskType: 'reference', seed: 42,
  };
  const modelItem = seedanceCatalog.models.find(model => model.id === 'seedance-2.5');
  const transition = buildVideoParameterSelection({
    params: oldParams, currentModelItem: modelItem, targetModelItem: modelItem,
    catalog: seedanceCatalog, nextOperationId: 'video_edit',
  });
  assert.equal(transition.params.operation, 'video_edit');
  assert.equal(transition.params.duration, -1);
  assert.equal(transition.params.aspectRatio, 'adaptive');
  assert.equal(transition.params.referenceTaskType, 'edit');
  assert.equal(transition.params.seed, undefined);
  assert.deepEqual(transition.errors, []);
});
