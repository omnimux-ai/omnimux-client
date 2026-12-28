import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const headerControlsSrc = readFileSync(join(here, 'HeaderControls.tsx'), 'utf8');
const canvasEditorSrc = readFileSync(join(here, '../CanvasEditor.tsx'), 'utf8');
const appSrc = readFileSync(join(here, '../../App.tsx'), 'utf8');
const execBarPath = join(here, 'ExecutionBar.tsx');
const themeCssSrc = readFileSync(join(here, '../../theme/components.css'), 'utf8');
const controllerSrc = readFileSync(join(here, '../../hooks/useExecutionController.ts'), 'utf8');

test('HeaderControls 不再暴露 onStartExecution 属性', () => {
  assert.equal(headerControlsSrc.includes('onStartExecution'), false);
});

test('HeaderControls 彻底移除全画布执行按钮与类名', () => {
  assert.equal(headerControlsSrc.includes('wf-header-capsule--exec-standalone'), false);
  assert.equal(headerControlsSrc.includes('wf-header-capsule__btn--run-all'), false);
  assert.equal(headerControlsSrc.includes("t('exec.runAll')"), false);
});

test('CanvasEditor 与 App 移除 onStartExecution 全画布触发绑定', () => {
  assert.equal(canvasEditorSrc.includes('onStartExecution'), false);
  assert.equal(appSrc.includes('onStartExecution'), false);
  assert.equal(appSrc.includes("mode: 'full'"), false);
});

test('ExecutionBar 移除全画布一键运行按钮', () => {
  assert.equal(existsSync(execBarPath), false, '已退役 ExecutionBar.tsx 不得残留');
  assert.equal(themeCssSrc.includes('.wf-exec-bar'), false, 'components.css 不得保留 .wf-exec-bar 死样式');
});

test('useExecutionController 拦截 mode: full 执行并阻断全画布运行', () => {
  assert.match(controllerSrc, /if\s*\(\s*opts\.mode\s*===\s*'full'\s*\)/);
  assert.match(controllerSrc, /创作画布不支持全画布一键运行/);
});

test('HeaderControls 不再渲染「检查生成输入」临时预检入口', () => {
  assert.equal(headerControlsSrc.includes('wf-generation-draft-entry'), false);
  assert.equal(headerControlsSrc.includes('GenerationProductDraft'), false);
  assert.equal(headerControlsSrc.includes('generationProductPreview'), false);
  assert.equal(headerControlsSrc.includes("generationDraft.entry"), false);
  assert.equal(headerControlsSrc.includes('draftOpen'), false);
});

test('画布主题不再保留生成草稿弹窗样式', () => {
  const themeSrc = readFileSync(join(here, '../../theme/components.css'), 'utf8');
  assert.equal(themeSrc.includes('wf-generation-draft'), false);
});

test('HeaderControls 移除顶栏全局执行控制胶囊与死回调 props', () => {
  for (const token of [
    'onPauseExecution',
    'onResumeExecution',
    'onCancelExecution',
    'onResetExecution',
    'useExecutionStore',
    'STATUS_LABEL_KEYS',
    'wf-header-capsule--exec',
    'wf-header-capsule--busy',
    'wf-header-capsule--terminal',
    'wf-header-capsule__status-pill',
    'exec.pauseTitle',
    'exec.resumeTitle',
    'exec.cancelTitle',
    'exec.resetTitle',
  ]) {
    assert.equal(headerControlsSrc.includes(token), false, `HeaderControls 不得再包含 ${token}`);
  }
});

test('CanvasEditor 与 App 不再传递顶栏执行控制回调 props', () => {
  for (const prop of [
    'onPauseExecution',
    'onResumeExecution',
    'onCancelExecution',
    'onResetExecution',
  ]) {
    assert.equal(canvasEditorSrc.includes(prop), false, `CanvasEditor 不得再包含 ${prop}`);
    assert.equal(appSrc.includes(prop), false, `App 不得再包含 ${prop}`);
  }
});

test('画布主题不再保留顶栏执行胶囊死样式', () => {
  const themeSrc = readFileSync(join(here, '../../theme/components.css'), 'utf8');
  for (const selector of [
    '.wf-header-capsule--exec-standalone',
    '.wf-header-capsule__btn--run-all',
    '.wf-header-capsule__status-pill',
  ]) {
    assert.equal(themeSrc.includes(selector), false, `components.css 不得再包含 ${selector}`);
  }
});
