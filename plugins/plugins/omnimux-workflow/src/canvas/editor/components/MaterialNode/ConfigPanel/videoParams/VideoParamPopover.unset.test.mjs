import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

// Execute the real facade; replace only hook plumbing and child controls.
const { outputFiles } = await build({
  entryPoints: [new URL('./VideoParamPopover.tsx', import.meta.url).pathname],
  bundle: true, write: false, format: 'esm', platform: 'node', jsx: 'automatic',
  plugins: [{ name: 'facade-controls', setup(builder) {
    builder.onResolve({ filter: /^react$|^react\/jsx-runtime$|^lucide-react$/ }, args => ({ path: args.path, namespace: 'test-react' }));
    builder.onLoad({ filter: /.*/, namespace: 'test-react' }, args => ({ contents: args.path === 'react'
      ? 'export const useMemo = fn => fn();'
      : args.path === 'lucide-react'
        ? 'export const FileText = "FileText"; export const X = "X";'
        : 'export const Fragment = "Fragment"; export const jsx = (type, props) => ({type, props}); export const jsxs = jsx;' }));
    builder.onResolve({ filter: /ui\/index\.ts$|CfgPopoverShell\.tsx$|CfgSegment\.tsx$|AspectCardGrid\.tsx$|DurationGrid\.tsx$|SegmentControls\.tsx$/ }, args => ({ path: args.path, namespace: 'test-controls' }));
    builder.onLoad({ filter: /.*/, namespace: 'test-controls' }, () => ({ contents:
      ['CustomSelect', 'CustomSlider', 'CfgPopoverShell', 'CfgSegment', 'AspectCardGrid', 'DurationGrid', 'BooleanSwitchSegment', 'OperationSegment', 'ResolutionSegment', 'SoundSwitchSegment'].map(name => `export const ${name} = '${name}';`).join('\n') }));
  } }],
});
const { VideoParamPopover } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
function render(schema, values = {}) {
  const changes = [];
  const tree = VideoParamPopover({ triggerRef: {current: null}, isOpen: true, onClose() {}, schema,
    params: { operation: 'text_to_video', effectiveOperations: [], duration: '', ...values },
    onParamChange: (...args) => changes.push(args) });
  const nodes = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    visit(node.props?.label);
    visit(node.props?.headerExtra);
    visit(node.props?.subHeader);
    visit(node.props?.children);
  }
  visit(tree);
  return { nodes, changes, get: type => nodes.find(node => node.type === type) };
}
for (const field of ['outputFormat', 'referenceTaskType', 'generationType']) {
  test(`advanced field ${field} is hidden and does not render CustomSelect`, () => {
    const view = render({ [field]: { options: [{value: 'only', label: '唯一'}] } });
    assert.equal(view.get('CustomSelect'), undefined);
  });
}
test('unset range duration is not selected and offers an explicit minimum confirmation', () => {
  const view = render({duration: {range: {min: 4, max: 12}}});
  const slider = view.get('CustomSlider');
  assert.ok(slider, 'range must immediately render a draggable slider defaulted to minimum');
  assert.equal(slider.props.value, 4);
  assert.equal(slider.props.unit, 's');
  assert.equal(slider.props.min, 4);
  assert.equal(slider.props.max, 12);
  assert.equal(view.nodes.some(n => n.type === 'button' && String(n.props?.children ?? '').includes('设为')), false);
  assert.deepEqual(view.changes, []);
  slider.props.onChange(8);
  assert.deepEqual(view.changes, [['duration', 8]]);
});
test('unset discrete duration never selects the five-second option', () => {
  const view = render({duration: {options: [{value: 5, label: '5s'}, {value: 10, label: '10s'}]}});
  assert.ok(view.nodes.some(n => n.props?.children === '5s'));
  assert.equal(view.get('CustomSlider'), undefined);
  const grid = view.get('DurationGrid');
  assert.ok(grid);
  assert.equal(grid.props.value, 5);
  grid.props.onChange(10);
  assert.deepEqual(view.changes, [['duration', 10]]);
});
test('unset auto-capable duration has neither mode selected before explicit choice', () => {
  const view = render({duration: {range: {min: 4, max: 12}, allowAuto: true}});
  assert.equal(view.get('CfgSegment').props.value, 'custom');
  assert.equal(view.get('CustomSlider').props.value, 4);
  view.get('CfgSegment').props.onChange('auto');
  assert.deepEqual(view.changes, [['duration', -1]]);
});
test('explicit duration still drives the range control', () => {
  const view = render({duration: {range: {min: 4, max: 12}}}, {duration: 8});
  const slider = view.get('CustomSlider');
  assert.equal(slider.props.value, 8);
  assert.equal(slider.props.unit, 's');
});
