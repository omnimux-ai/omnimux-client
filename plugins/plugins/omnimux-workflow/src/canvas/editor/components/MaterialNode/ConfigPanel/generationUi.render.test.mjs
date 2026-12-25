import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';
import { buildModelCatalog } from '../../../../../../../omnimux/src/catalog/list.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../../../..');
const tmp = await mkdtemp(resolve(tmpdir(), 'omnimux-generation-ui-'));
const output = resolve(tmp, 'render.cjs');
const stubs = {
  'useUpstreamMedia': `export const useUpstreamMedia = () => globalThis.__generationTestUpstreams ?? []; export const toUpstreamSnapshots = items => items;`,
  'useModelParameterSchema': `export const getCachedCatalog = () => null; export const useModelParameterSchema = (kind, id, catalog) => ({ schema: {}, modelItem: catalog?.[kind]?.find(m => m.id === id), aspectRatioOptions: [], defaultAspectRatio: '16:9', isAspectRatioValid: () => true, defaultDuration: 5, isDurationValid: () => true });`,
  'canvasStore': `const state = () => ({ nodes: globalThis.__generationTestNodes ?? [], edges: (globalThis.__generationTestUpstreams ?? []).filter(item => item.edgeId).map(item => ({id:item.edgeId,source:item.nodeId,target:'target',targetHandle:'in'}))}); export const useCanvasStore = Object.assign(selector => selector(state()), { getState: state, subscribe: () => () => {} });`,
  'generationPreferencesStore': `export const rememberGenerationModel = async () => {};`,
  'i18n': `import zh from ${JSON.stringify(resolve(root, 'src/canvas/i18n/dict.zh.ts'))}; export const useT = () => key => zh[key] ?? key;`,
  'ui': `import React from 'react'; export const CustomSelect = ({options=[]}) => React.createElement('div', {'data-model-options': options.length}, options.map(o => React.createElement('span', {key:o.value}, o.label))); export const CustomSlider = () => null; export const toast = {error: () => {}};`,
};
await build({
  absWorkingDir: root,
  stdin: {
    contents: `import React from 'react'; import {renderToStaticMarkup} from 'react-dom/server'; import ConfigPanel from ${JSON.stringify(resolve(here, 'index.tsx'))}; export function render(nodeData,catalog,upstreams=[],nodes=[],execBusy=false) { globalThis.__generationTestUpstreams=upstreams; globalThis.__generationTestNodes=nodes; return renderToStaticMarkup(React.createElement(ConfigPanel,{nodeId:'target',nodeData,catalog,onUpdateNodeData:()=>{},onGenerate:()=>{},execBusy})); }`,
    resolveDir: root,
  },
  bundle: true, jsx: 'automatic', platform: 'node', format: 'cjs', outfile: output, logLevel: 'silent',
  plugins: [{ name: 'panel-test-boundaries', setup(build) {
    build.onResolve({filter: /(?:useUpstreamMedia|useModelParameterSchema|canvasStore|generationPreferencesStore|\/i18n|\/ui)$/}, args => {
      const name = args.path.split('/').pop();
      return name in stubs ? {path: name, namespace:'panel-test'} : undefined;
    });
    build.onLoad({filter: /.*/, namespace:'panel-test'}, args => ({ contents: stubs[args.path], loader:'tsx', resolveDir: root }));
  }}],
});
const { render } = createRequire(import.meta.url)(output);
await rm(tmp, {recursive: true, force: true});

function fixture(type, multiple = true) {
  const prompt = {slot:'prompt', type:'text', role:'prompt', source:'node_field', min:1, max:1};
  const operations = [{id:'plain', label:'文本对话', listed:true, output:{type}, inputs:[prompt]}];
  if (multiple) operations.push({id:'with_image',label:'图文对话',listed:true,output:{type},inputs:[prompt,{slot:'images',type:'image',role:'reference',source:'upstream_edge',min:0,max:4}]});
  const model = {id:'test-model',label:'Test model',listed:true,operations};
  return {source:'omnimux',text:[],image:[],video:[],audio:[],[type]:[model],models:[model]};
}
const node = (materialType, extra={}) => ({materialType,kind:'generate',selectedTool:'text-to-text',params:{model:'test-model',operation:'plain'},prompt:'',...extra});

test('retired image line shows a reselect action only until a valid choice is saved', () => {
  const catalog = fixture('image', false);
  catalog.models[0].channelGroups = [{ id: 'available', label: '可用线路', enabled: true }];
  const params = { model: 'test-model', operation: 'plain', routing: { allowedGroups: ['retired'] } };
  const material = { selectedTool: 'text-to-image', params, prompt: 'Preserved draft' };
  const blocked = render(node('image', material), catalog);
  assert.doesNotMatch(blocked, /wf-channel-fallback-banner/);
  assert.match(blocked, /title="原线路已下线，请重选"/);
  assert.match(blocked, /aria-disabled="true" class="wf-generate-btn__send"/);
  assert.match(blocked, /Preserved draft/);
  const chosen = render(node('image', { ...material, params: { ...params, routing: { allowedGroups: ['available'] } } }), catalog);
  assert.doesNotMatch(chosen, /wf-channel-fallback-banner/);
  assert.doesNotMatch(chosen, /aria-disabled="true"/);
});

test('H3 keeps its editor available, names the missing well, and blocks another click while busy', () => {
  const bundled = JSON.parse(readFileSync(resolve(root, '../omnimux/src/catalog/cloud/bundled/pricing.json'), 'utf8'));
  const catalog = buildModelCatalog({ snapshot: bundled, env: {} });
  const params = { model: 'minimax-h3-video', operation: 'digital_human', routing: { allowedGroups: ['default'] } };
  const htmlFor = (kinds, draft, busy = false) => {
    const sources = kinds.map(kind => ({ id: kind, type: 'material', data: { materialType: kind, nodeKind: 'import',
      mediaUrl: `https://example.test/${kind}` } }));
    const upstreams = sources.map(source => ({ nodeId: source.id, edgeId: source.id, materialType: source.id,
      label: source.id, availability: 'ready', hasMedia: true, url: source.data.mediaUrl }));
    const slotBindings = Object.fromEntries(kinds.map(kind => [`reference_${kind}`, [{ edgeId: kind, sourceNodeId: kind, use: 'active', role: 'reference' }]]));
    return render(node('video', { selectedTool: 'text-to-video', nodeKind: 'generate', params, autoOperationId: null,
      inputBindingVersion: 1, slotBindings, prompt: draft }), catalog, upstreams, sources, busy);
  };
  const button = html => html.match(/<button[^>]*wf-generate-btn__send[^>]*>/)?.[0] ?? '';
  const empty = htmlFor([], '留给下个镜头');
  assert.match(empty, /contentEditable="true"/i);
  assert.match(empty, /留给下个镜头/);
  assert.match(empty, /data-slot="reference_image"/);
  assert.match(empty, /data-slot="reference_audio"/);
  assert.match(button(empty), /title="[^"]*角色图/);
  assert.match(button(htmlFor(['image'], '')), /title="[^"]*驱动音频/);
  assert.match(button(htmlFor(['image', 'audio'], '')), /aria-disabled="false"/);
  assert.match(button(htmlFor(['image', 'audio'], '新草稿', true)), /aria-disabled="true"/);
});

test('new text panel has no quiet input hint element, no mode selector, and a disabled generation action', () => {
  const html = render(node('text'),fixture('text'));
  assert.doesNotMatch(html, /data-testid="wf-input-hint"/);
  assert.doesNotMatch(html, /wf-compat-error/);
  assert.match(html, /title="请输入内容或连接上游文本"/);
  assert.match(html, /描述你想生成、分析或改写的内容，也可以连接参考素材。/);
  assert.doesNotMatch(html, /role="alert"|wf-operation-mode-inline|文本对话|图文对话/);
  assert.match(html, /aria-disabled="true"/);
});

test('upstream text enables generation without adding a local prompt', () => {
  const html = render(node('text'), fixture('text'), [{nodeId:'source',label:'参考文本',materialType:'text',textContent:'Explain this',hasMedia:true}]);
  assert.doesNotMatch(html, /wf-input-hint|aria-disabled="true"/);
});

test('audio modes come from the selected model, with no fixed speech/music tabs', () => {
  const single = render(node('audio', {selectedTool:'text-to-music',prompt:'Music'}),fixture('audio',false));
  assert.doesNotMatch(single, /wf-config-panel__audio-tabs|wf-operation-mode-inline|音频生成|音乐生成/);
  // 无媒体输入的操作不合成音频槽；底栏仍保持精简。
  assert.doesNotMatch(single, /wf-cfg-summary-bar|data-show-mode/);
  assert.doesNotMatch(single, /data-testid="wf-slot-wells"|data-slot="reference_audio"/);
  const multi = render(node('audio', {prompt:'Music'}),fixture('audio'));
  assert.doesNotMatch(multi, /wf-operation-mode-inline|advanced-drawer|wf-cfg-summary-bar/);
  assert.doesNotMatch(multi, /data-testid="wf-slot-wells"|data-slot="images"/);
  const musicCatalog = fixture('audio', false);
  musicCatalog.models[0].operations.push({id:'text_to_music',listed:true,output:{type:'audio'},inputs:[{slot:'reference_audio',type:'audio',role:'reference',source:'upstream_edge',min:0,max:1}]});
  const music = render(node('audio', {prompt:'Music',params:{model:'test-model',operation:'text_to_music'}}), musicCatalog);
  assert.match(music, /data-testid="wf-slot-wells"/);
  assert.match(music, /data-slot="reference_audio"/);
});

test('text sources occupy the input header without creating media slots or copying the editor value', () => {
  const empty = render(node('text'), fixture('text', false));
  assert.match(empty, /wf-config-panel__prompt-header--empty-slots/);
  const supplied = render(node('text'), fixture('text', false), [{nodeId:'source',edgeId:'text-edge',label:'正文来源',materialType:'text',textContent:'1dog',hasMedia:true,availability:'ready'}]);
  assert.match(supplied, /class="wf-slot-well__tile-name">正文来源<\/span>/);
  assert.doesNotMatch(supplied, /class="wf-slot-well__tile-name">1dog<\/span>/);
  assert.doesNotMatch(supplied, /wf-config-panel__prompt-header--empty-slots|data-testid="wf-slot-wells"/);
  assert.match(supplied, /<textarea[^>]*><\/textarea>/);
});

test('image panel always exposes the optional reference well and never a mode selector', () => {
  const catalog = fixture('image');
  const html = render(node('image', {prompt:'Draw'}), catalog);
  assert.match(html, /data-testid="wf-slot-wells"/);
  assert.match(html, /data-slot="images"/);
  assert.doesNotMatch(html, /wf-image-operation-mode-section|生成方式/);
  assert.doesNotMatch(html, /aria-disabled="true"/);
  const withImage = render(node('image', {prompt:'Draw', params:{model:'test-model',operation:'with_image'}}), catalog);
  assert.match(withImage, /data-testid="wf-slot-wells"/);
  assert.match(withImage, /data-slot="images"/);
  const solo = render(node('image', {prompt:'Draw'}), fixture('image', false));
  assert.doesNotMatch(solo, /data-testid="wf-slot-wells"/);
});

function bindableImageFixture(withReference = false) {
  const prompt = { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1,
    valueSources: ['local_field', 'upstream_output'], composition: { kind: 'content_with_instruction', localRole: 'instruction' } };
  const inputs = [prompt];
  if (withReference) inputs.push({ slot: 'references', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 1 });
  const operation = { id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' }, inputs };
  const model = { id: 'image-model', label: 'Image model', listed: true, operations: [operation] };
  return { source: 'omnimux', text: [], image: [model], video: [], audio: [], models: [model] };
}
const bindableImageNode = (extra = {}) => ({
  materialType: 'image', kind: 'generate', nodeKind: 'generate', selectedTool: 'text-to-image',
  params: { model: 'image-model', operation: 'text_to_image' }, prompt: '', inputBindingVersion: 1, ...extra,
});
const textUpstream = (id, content) => ({
  nodeId: id, edgeId: `e-${id}`, label: content, materialType: 'text', textContent: content,
  hasMedia: true, availability: 'ready',
});
function textChipCounts(html) {
  return {
    effective: (html.match(/wf-effective-text--slot/g) || []).length,
    slotWells: (html.match(/class="wf-slot-well wf-slot-well--filled" role="button" tabindex="0" data-slot="prompt"/g) || []).length,
  };
}

test('image node with one text upstream renders exactly one text chip', () => {
  const html = render(bindableImageNode(), bindableImageFixture(), [textUpstream('text-1', '11111')]);
  const counts = textChipCounts(html);
  assert.equal(counts.effective + counts.slotWells, 1, JSON.stringify(counts));
});

test('image node with multiple text upstreams renders each once in stable order', () => {
  const html = render(bindableImageNode(), bindableImageFixture(), [
    textUpstream('text-1', '11111'), textUpstream('text-2', '22222'),
  ]);
  const counts = textChipCounts(html);
  assert.equal(counts.effective + counts.slotWells, 2, JSON.stringify(counts));
  assert.ok(html.indexOf('11111') < html.indexOf('22222'), 'text chip order must follow edge order');
});

test('image node text chips stay deduplicated across repeated renders and disappear after upstream removal', () => {
  const catalog = bindableImageFixture();
  const first = render(bindableImageNode(), catalog, [textUpstream('text-1', '11111')]);
  const second = render(bindableImageNode(), catalog, [textUpstream('text-1', '11111')]);
  assert.deepEqual(textChipCounts(first), textChipCounts(second));
  assert.equal(textChipCounts(second).effective + textChipCounts(second).slotWells, 1);
  const without = render(bindableImageNode(), catalog, []);
  assert.equal(textChipCounts(without).effective + textChipCounts(without).slotWells, 0);
  assert.doesNotMatch(without, /data-testid="wf-prompt-references"/);
});

test('image node keeps image and file inputs while deduplicating text chips', () => {
  const catalog = bindableImageFixture(true);
  const html = render(bindableImageNode(), catalog, [
    textUpstream('text-1', '11111'),
    { nodeId: 'img-1', edgeId: 'e-img-1', label: '参考图.png', materialType: 'image',
      url: 'https://fixture.test/ref.png', hasMedia: true, availability: 'ready' },
  ]);
  const counts = textChipCounts(html);
  assert.equal(counts.effective + counts.slotWells, 1, JSON.stringify(counts));
  assert.match(html, /data-slot="references"/);
});

test('JSON document upstream renders a file card and invalid JSON blocks generation', () => {
  const valid = render(
    node('video', { prompt: '本地提示词', params: { model: 'test-model', operation: 'plain' } }),
    fixture('video', false),
    [{
      nodeId: 'doc-1', edgeId: 'doc-edge', label: '分镜脚本.json', materialType: 'document',
      documentText: JSON.stringify({ prompt: '来自 JSON 的提示词', duration: 8, shots: ['s1'] }),
      textContent: '来自 JSON 的提示词', hasMedia: true, availability: 'ready',
    }],
  );
  assert.match(valid, /data-testid="wf-document-inputs"/);
  assert.match(valid, /分镜脚本\.json/);
  assert.match(valid, /data-testid="wf-document-input"/);
  assert.match(valid, /已读取：prompt、duration/);
  assert.match(valid, /已忽略字段：shots/);
  assert.doesNotMatch(valid, /aria-disabled="true"/);

  const invalid = render(
    node('video', { prompt: '本地提示词', params: { model: 'test-model', operation: 'plain' } }),
    fixture('video', false),
    [{
      nodeId: 'doc-2', edgeId: 'doc-edge-2', label: '坏文件.json', materialType: 'document',
      documentText: '{"prompt":', hasMedia: true, availability: 'unavailable',
      availabilityMessage: 'JSON 文件解析失败：Unexpected end',
    }],
  );
  assert.match(invalid, /data-testid="wf-document-inputs"/);
  assert.match(invalid, /JSON 文件解析失败/);
  assert.match(invalid, /aria-disabled="true"/);
});

test('automatic model adaptation hint stays out of the DOM (Epic #63)', () => {
  const html = render(node('text',{prompt:'Explain',compat:{status:'ready',adaptation:{toModelLabel:'Gemini 3.8 Flash',inputTypes:['video']}}}),fixture('text'));
  // 输入适配由选中态/灰态表达，旧 wf-model-adaptation 提示块已删除。
  assert.doesNotMatch(html,/wf-model-adaptation/);
  assert.doesNotMatch(html,/已切换至 Gemini 3.8 Flash，以处理视频输入/);
});

test('top prompt toolbar renders above slot row with new labels and omits slot row when empty (#799)', () => {
  const imageHtml = render(node('image', { prompt: 'Draw' }), fixture('image'));
  const toolbarIdx = imageHtml.indexOf('data-testid="wf-prompt-toolbar"');
  const slotRowIdx = imageHtml.indexOf('data-testid="wf-prompt-slot-row"');
  const wellsIdx = imageHtml.indexOf('data-testid="wf-slot-wells"');
  assert.ok(toolbarIdx !== -1 && slotRowIdx !== -1 && wellsIdx !== -1);
  assert.ok(toolbarIdx < slotRowIdx && slotRowIdx < wellsIdx, 'toolbar must render strictly before slot row and SlotWells');
  assert.match(imageHtml, />画布参考<\/span>/);
  assert.match(imageHtml, />预设提示词<\/span>/);

  const emptyTextHtml = render(node('text', { prompt: '' }), fixture('text', false));
  assert.match(emptyTextHtml, /data-testid="wf-prompt-toolbar"/);
  assert.match(emptyTextHtml, />预设提示词<\/span>/);
  assert.doesNotMatch(emptyTextHtml, /data-testid="wf-prompt-slot-row"/);
});
