import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  registerOriginConfigPanel,
  resolveConfigPanelShellWidth,
  resolveOriginConfigPanel,
} from './originPanelRegistry.ts';

test('originPanelRegistry resolves registered origin entries, falls back cleanly, and disposes safely', () => {
  const Dummy = () => null;
  assert.equal(resolveOriginConfigPanel('unregistered_origin'), null);
  assert.equal(resolveOriginConfigPanel(undefined), null);
  assert.equal(resolveConfigPanelShellWidth({ origin: 'unregistered_origin' }), 600);

  const dispose = registerOriginConfigPanel({
    origin: 'test_origin_panel',
    panelWidth: 420,
    component: Dummy,
  });
  assert.equal(resolveOriginConfigPanel('test_origin_panel')?.component, Dummy);
  assert.equal(resolveConfigPanelShellWidth({ origin: 'test_origin_panel' }), 420);

  dispose();
  assert.equal(resolveOriginConfigPanel('test_origin_panel'), null);
  assert.equal(resolveConfigPanelShellWidth({ origin: 'test_origin_panel' }), 600);
});
