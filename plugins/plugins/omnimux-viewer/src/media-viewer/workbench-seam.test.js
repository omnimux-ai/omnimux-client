import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { clearPersistedMediaViewerStore, getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';

function resetGlobalMediaStore() {
  clearPersistedMediaViewerStore();
  delete globalThis[Symbol.for('omnimux.mediaViewer.store')];
}

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let tempDir;
let MediaViewerTab;

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'viewer-workbench-seam-'));
  const outfile = join(tempDir, 'tab.mjs');
  await esbuild.build({
    entryPoints: [join(here, 'MediaViewerTab.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    plugins: [{
      name: 'test-externals',
      setup(build) {
        build.onResolve({ filter: /^react$/ }, () => ({ path: require.resolve('react'), external: true }));
        build.onResolve({ filter: /^react-dom(?:\/|$)/ }, (args) => ({ path: require.resolve(args.path), external: true }));
        build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: require.resolve('react/jsx-runtime'), external: true }));
        build.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'ui-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'ui-stub' }, () => ({
          contents: [
            'export const Button = (props) => props.children || null;',
            'export const CopyButton = (props) => props.label || null;',
            'export const GenWaveCard = () => null;',
            'export const ConfirmModal = () => null;',
            'export const SearchField = () => null;',
            'export const DropdownSelect = () => null;',
            'export const IconChevronLeftOutline14 = () => null;',
            'export const Tabs = () => null;',
            'export const EmptyState = () => null;',
            'export const IconButton = (props) => props.children || null;',
            'export const IconCloseOutline16 = () => null;',
            'export const IconDownloadOutline16 = () => null;',
            'export const IconRightUpOutline14 = () => null;',
          ].join(' '),
          loader: 'js',
        }));
      },
    }],
  });
  ({ MediaViewerTab } = await import(pathToFileURL(outfile).href));
});

after(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe('MediaViewerTab window.__omnimuxWorkbench seam', () => {
  it('resolves sessionId and context contributors via window.__omnimuxWorkbench without Hub private imports', async () => {
    const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>');
    const saved = {
      window: globalThis.window,
      document: globalThis.document,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    };
    const registered = new Map();
    const unregistered = [];
    let currentSession = 'wb-session-a';
    const wbListeners = new Set();

    dom.window.__omnimuxWorkbench = {
      getCurrentSessionId: () => currentSession,
      subscribe: (fn) => {
        wbListeners.add(fn);
        return () => wbListeners.delete(fn);
      },
      registerContextContributor(tabId, fn) {
        registered.set(tabId, fn);
        return () => {
          unregistered.push(tabId);
          if (registered.get(tabId) === fn) registered.delete(tabId);
        };
      },
    };

    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    resetGlobalMediaStore();
    const store = getGlobalMediaViewerStore();
    store.addMedia({ id: 'wb-a1', url: 'https://example.com/wb-a1.png', title: 'WB-A1', sessionId: 'wb-session-a' });
    store.addMedia({ id: 'wb-b1', url: 'https://example.com/wb-b1.png', title: 'WB-B1', sessionId: 'wb-session-b' });

    const root = createRoot(dom.window.document.getElementById('root'));
    let unmounted = false;
    try {
      await act(async () => {
        root.render(React.createElement(MediaViewerTab, {}));
      });
      const htmlA = dom.window.document.body.innerHTML;
      assert.equal(htmlA.includes('https://example.com/wb-a1.png'), true);
      assert.equal(htmlA.includes('https://example.com/wb-b1.png'), false);

      assert.equal(registered.has('omnimux:media-viewer'), true);
      const ctxA = registered.get('omnimux:media-viewer')();
      assert.equal(ctxA.view.kind, 'canvas');
      assert.equal(ctxA.view.activeMediaId, 'wb-a1');

      await act(async () => {
        currentSession = 'wb-session-b';
        for (const fn of wbListeners) fn();
      });
      const htmlB = dom.window.document.body.innerHTML;
      assert.equal(htmlB.includes('https://example.com/wb-b1.png'), true);
      assert.equal(htmlB.includes('https://example.com/wb-a1.png'), false);

      assert.equal(registered.has('omnimux:media-viewer'), true);
      const ctxB = registered.get('omnimux:media-viewer')();
      assert.equal(ctxB.view.activeMediaId, 'wb-b1');

      await act(async () => {
        root.unmount();
        unmounted = true;
      });
      assert.equal(registered.has('omnimux:media-viewer'), false);
      assert.deepEqual(unregistered, ['omnimux:media-viewer', 'omnimux:media-viewer']);
    } finally {
      if (!unmounted) {
        await act(async () => {
          root.unmount();
        });
      }
      resetGlobalMediaStore();
      Object.assign(globalThis, saved);
      dom.window.close();
    }
  });

  it('keeps subscribing to window.__omnimuxWorkbench when sessions prop is passed with undefined current (rc.3 path) and falls back to sessions.list', async () => {
    const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>');
    const saved = {
      window: globalThis.window,
      document: globalThis.document,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    };
    const registered = new Map();
    let workbenchSession = 'rc3-session-a';
    let listSession = 'list-fallback';
    const wbListeners = new Set();
    const listListeners = new Set();

    dom.window.__omnimuxWorkbench = {
      getCurrentSessionId: () => workbenchSession,
      subscribe: (fn) => {
        wbListeners.add(fn);
        return () => wbListeners.delete(fn);
      },
      registerContextContributor(tabId, fn) {
        registered.set(tabId, fn);
        return () => {
          if (registered.get(tabId) === fn) registered.delete(tabId);
        };
      },
    };

    const sessions = {
      list: {
        getSnapshot() {
          if (this !== sessions.list) throw new Error('sessions.list this-binding lost');
          return { current: listSession === null ? undefined : listSession };
        },
        subscribe(fn) {
          if (this !== sessions.list) throw new Error('sessions.list.subscribe this-binding lost');
          listListeners.add(fn);
          return () => listListeners.delete(fn);
        },
      },
    };

    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    resetGlobalMediaStore();
    const store = getGlobalMediaViewerStore();
    store.addMedia({ id: 'rc3-a1', url: 'https://example.com/rc3-a1.png', title: 'RC3-A1', sessionId: 'rc3-session-a' });
    store.addMedia({ id: 'rc3-b1', url: 'https://example.com/rc3-b1.png', title: 'RC3-B1', sessionId: 'rc3-session-b' });
    store.addMedia({ id: 'fb-1', url: 'https://example.com/fb-1.png', title: 'FB-1', sessionId: 'list-fallback' });

    const root = createRoot(dom.window.document.getElementById('root'));
    try {
      // Simulate rc.3 where sessions.list returns current: undefined while __omnimuxWorkbench tracks the session.
      listSession = null;
      await act(async () => {
        root.render(React.createElement(MediaViewerTab, { sessions }));
      });
      assert.equal(dom.window.document.body.innerHTML.includes('https://example.com/rc3-a1.png'), true);
      assert.equal(registered.get('omnimux:media-viewer')?.().view.activeMediaId, 'rc3-a1');

      // Switch session solely via window.__omnimuxWorkbench while sessions prop is still present.
      await act(async () => {
        workbenchSession = 'rc3-session-b';
        for (const fn of wbListeners) fn();
      });
      assert.equal(dom.window.document.body.innerHTML.includes('https://example.com/rc3-b1.png'), true);
      assert.equal(dom.window.document.body.innerHTML.includes('https://example.com/rc3-a1.png'), false);
      assert.equal(registered.get('omnimux:media-viewer')?.().view.activeMediaId, 'rc3-b1');

      // Priority: __omnimuxWorkbench wins over sessions.list.current when both exist; when workbench clears, fall back to sessions.list.
      await act(async () => {
        listSession = 'list-fallback';
        for (const fn of listListeners) fn();
      });
      assert.equal(dom.window.document.body.innerHTML.includes('https://example.com/rc3-b1.png'), true);
      assert.equal(dom.window.document.body.innerHTML.includes('https://example.com/fb-1.png'), false);

      await act(async () => {
        workbenchSession = undefined;
        for (const fn of wbListeners) fn();
      });
      assert.equal(dom.window.document.body.innerHTML.includes('https://example.com/fb-1.png'), true);
      assert.equal(registered.get('omnimux:media-viewer')?.().view.activeMediaId, 'fb-1');
    } finally {
      await act(async () => {
        root.unmount();
      });
      resetGlobalMediaStore();
      Object.assign(globalThis, saved);
      dom.window.close();
    }
  });
});
