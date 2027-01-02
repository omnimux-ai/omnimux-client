import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  attachDragEventListeners,
  extractDroppedDirectories,
  isConversationDropTarget,
  resolveConversationDropRoot,
} from './useDragDrop.ts';

function buildFixtureDom() {
  return new JSDOM(`<!doctype html><html><body>
    <div data-frame>
      <aside data-sidebar-col>
        <div id="sidebar-item">Bots</div>
      </aside>
      <div data-phase="active" id="conv-root">
        <div data-conversation-content id="conv-content">
          <div id="conv-scroll">message</div>
          <div data-composer-card id="composer-card">
            <span id="composer-anchor" hidden></span>
          </div>
        </div>
      </div>
      <div data-rightbar-col id="rightbar-col">
        <div data-sidebar-right-session="sess-1" id="rightbar-session">
          <div id="canvas-pane">canvas</div>
          <div id="clip-bin">clip</div>
        </div>
      </div>
      <div data-dockkit-float="float-1" id="float-pane">
        <div id="float-drop">float</div>
      </div>
      <div data-shell-overlay id="shell-overlay">
        <div id="overlay-inner">overlay</div>
      </div>
    </div>
  </body></html>`, { url: 'http://127.0.0.1/' });
}

function makeDragEvent(win: Window, type: string, options: {
  types?: string[];
  files?: File[];
  relatedTarget?: EventTarget | null;
} = {}) {
  const types = options.types ?? ['Files'];
  const files = options.files ?? [];
  const dt = {
    types,
    files,
    items: files.map((file) => ({
      kind: 'file',
      webkitGetAsEntry: () => ({ isDirectory: false }),
      getAsFile: () => file,
    })),
    dropEffect: 'none',
  };
  const event = new win.Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, 'dataTransfer', { value: dt, configurable: true });
  Object.defineProperty(event, 'relatedTarget', { value: options.relatedTarget ?? null, configurable: true });
  Object.defineProperty(event, 'clientX', { value: 240, configurable: true });
  Object.defineProperty(event, 'clientY', { value: 240, configurable: true });
  return { event, dataTransfer: dt };
}

function mountController(dom: JSDOM, options: { canAcceptDrop?: boolean; useScope?: boolean } = {}) {
  const win = dom.window as unknown as Window;
  const doc = dom.window.document;
  const anchor = doc.getElementById('composer-anchor');
  const scope = resolveConversationDropRoot(anchor);
  let dragActive = false;
  let depth = 0;
  const droppedBatches: File[][] = [];
  const detach = attachDragEventListeners(
    {
      canAcceptDrop: options.canAcceptDrop ?? true,
      onAddFiles: (files) => {
        droppedBatches.push(Array.from(files));
      },
      getScopeElement: options.useScope === false ? undefined : () => scope,
      setDragActive: (active) => {
        dragActive = active;
      },
      getDepth: () => depth,
      setDepth: (val) => {
        depth = val;
      },
    },
    win,
    doc,
  );
  return {
    win,
    doc,
    scope,
    detach,
    getDragActive: () => dragActive,
    getDepth: () => depth,
    getDroppedBatches: () => droppedBatches,
  };
}

describe('extractDroppedDirectories', () => {
  it('identifies directory entries via webkitGetAsEntry without misclassifying regular files', () => {
    const folder = { name: '磁力片小课堂' } as File;
    const note = { name: 'notes.md' } as File;
    const transfer = {
      items: [
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) },
        { kind: 'string', webkitGetAsEntry: () => null },
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) },
      ],
    } as unknown as DataTransfer;

    const dirs = extractDroppedDirectories(transfer, [folder, note]);
    assert.equal(dirs.size, 1);
    assert.equal(dirs.has(folder), true);
    assert.equal(dirs.has(note), false);
  });

  it('returns an empty set when webkitGetAsEntry is unavailable', () => {
    const file = { name: 'unknown' } as File;
    const transfer = {
      items: [{ kind: 'file' }],
    } as unknown as DataTransfer;
    const dirs = extractDroppedDirectories(transfer, [file]);
    assert.equal(dirs.size, 0);
  });
});

describe('conversation drop zone scoping', () => {
  it('resolves the owning [data-phase] wrapper around [data-conversation-content]', () => {
    const dom = buildFixtureDom();
    const anchor = dom.window.document.getElementById('composer-anchor');
    const resolved = resolveConversationDropRoot(anchor);
    assert.equal(resolved?.id ?? null, 'conv-root');

    const soloDom = new JSDOM('<div data-conversation-content id="solo"><div data-composer-card><span id="a"></span></div></div>');
    const soloResolved = resolveConversationDropRoot(soloDom.window.document.getElementById('a'));
    assert.equal(soloResolved?.id ?? null, 'solo');
    assert.equal(resolveConversationDropRoot(null), null);
  });

  it('accepts only targets inside the owning conversation column and blocks all other regions', () => {
    const dom = buildFixtureDom();
    const doc = dom.window.document;
    const scope = resolveConversationDropRoot(doc.getElementById('composer-anchor'));

    assert.equal(isConversationDropTarget(doc.getElementById('conv-scroll'), scope, doc), true);
    assert.equal(isConversationDropTarget(doc.getElementById('composer-card'), scope, doc), true);
    assert.equal(isConversationDropTarget(doc.getElementById('sidebar-item'), scope, doc), false);
    assert.equal(isConversationDropTarget(doc.getElementById('canvas-pane'), scope, doc), false);
    assert.equal(isConversationDropTarget(doc.getElementById('clip-bin'), scope, doc), false);
    assert.equal(isConversationDropTarget(doc.getElementById('float-drop'), scope, doc), false);
    assert.equal(isConversationDropTarget(doc.getElementById('overlay-inner'), scope, doc), false);
    assert.equal(isConversationDropTarget(doc.getElementById('conv-scroll'), null, doc), false);

    scope?.setAttribute('hidden', 'hidden');
    assert.equal(isConversationDropTarget(doc.getElementById('conv-scroll'), scope, doc), false);
    scope?.removeAttribute('hidden');

    const frame = doc.querySelector('[data-frame]');
    frame?.setAttribute('data-rightbar-fullscreen', 'true');
    assert.equal(isConversationDropTarget(doc.getElementById('conv-scroll'), scope, doc), false);
    frame?.removeAttribute('data-rightbar-fullscreen');

    // Collapsed fullscreen panel (e.g. narrow <768px viewport with rightbar closed) must NOT block Conversation.
    const rbSession = doc.getElementById('rightbar-session')!;
    rbSession.setAttribute('data-sidebar-right-panel', 'fullscreen');
    assert.equal(isConversationDropTarget(doc.getElementById('conv-scroll'), scope, doc), true);

    // Inactive background session hidden with open fullscreen flag must NOT block active Conversation.
    const hiddenWrapper = doc.createElement('div');
    hiddenWrapper.setAttribute('hidden', '');
    const hiddenPanel = doc.createElement('div');
    hiddenPanel.setAttribute('data-sidebar-right-panel', 'fullscreen');
    hiddenPanel.setAttribute('data-sidebar-right-open', 'true');
    hiddenWrapper.appendChild(hiddenPanel);
    doc.body.appendChild(hiddenWrapper);
    assert.equal(isConversationDropTarget(doc.getElementById('conv-scroll'), scope, doc), true);

    // Active visible open fullscreen panel MUST block Conversation.
    rbSession.setAttribute('data-sidebar-right-open', 'true');
    assert.equal(isConversationDropTarget(doc.getElementById('conv-scroll'), scope, doc), false);
    rbSession.removeAttribute('data-sidebar-right-open');
    rbSession.removeAttribute('data-sidebar-right-panel');
    hiddenWrapper.remove();

    const modal = doc.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    doc.body.appendChild(modal);
    assert.equal(isConversationDropTarget(doc.getElementById('conv-scroll'), scope, doc), false);
  });

  it('clears chat overlay when sweeping from conversation into rightbar canvas', () => {
    const dom = buildFixtureDom();
    const ctrl = mountController(dom);
    try {
      const conv = ctrl.doc.getElementById('conv-scroll')!;
      const canvas = ctrl.doc.getElementById('canvas-pane')!;

      const enterConv = makeDragEvent(ctrl.win, 'dragenter');
      conv.dispatchEvent(enterConv.event);
      assert.equal(ctrl.getDragActive(), true);

      const enterCanvas = makeDragEvent(ctrl.win, 'dragenter', { relatedTarget: conv });
      canvas.dispatchEvent(enterCanvas.event);
      assert.equal(ctrl.getDragActive(), false);
      assert.equal(ctrl.getDepth(), 0);
    } finally {
      ctrl.detach();
    }
  });

  it('resets chat overlay via window capture drop even when canvas calls stopPropagation()', () => {
    const dom = buildFixtureDom();
    const ctrl = mountController(dom);
    try {
      const conv = ctrl.doc.getElementById('conv-scroll')!;
      const canvas = ctrl.doc.getElementById('canvas-pane')!;
      const file = new ctrl.win.File(['x'], 'ref.png', { type: 'image/png' });

      canvas.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      conv.dispatchEvent(makeDragEvent(ctrl.win, 'dragenter').event);
      assert.equal(ctrl.getDragActive(), true);

      const dropCanvas = makeDragEvent(ctrl.win, 'drop', { files: [file] });
      canvas.dispatchEvent(dropCanvas.event);
      assert.equal(ctrl.getDragActive(), false);
      assert.equal(ctrl.getDepth(), 0);
      assert.equal(ctrl.getDroppedBatches().length, 0);
    } finally {
      ctrl.detach();
    }
  });

  it('never leaks rightbar drops into chat even when a rightbar zone omits stopPropagation()', () => {
    const dom = buildFixtureDom();
    const ctrl = mountController(dom);
    try {
      const clipBin = ctrl.doc.getElementById('clip-bin')!;
      const floatDrop = ctrl.doc.getElementById('float-drop')!;
      const file = new ctrl.win.File(['x'], 'clip.mp4', { type: 'video/mp4' });

      clipBin.dispatchEvent(makeDragEvent(ctrl.win, 'dragover').event);
      assert.equal(ctrl.getDragActive(), false);
      const clipDrop = makeDragEvent(ctrl.win, 'drop', { files: [file] });
      clipBin.dispatchEvent(clipDrop.event);
      assert.equal(clipDrop.event.defaultPrevented, true);
      assert.equal(ctrl.getDragActive(), false);
      assert.equal(ctrl.getDroppedBatches().length, 0);

      const floatDropEv = makeDragEvent(ctrl.win, 'drop', { files: [file] });
      floatDrop.dispatchEvent(floatDropEv.event);
      assert.equal(ctrl.getDragActive(), false);
      assert.equal(ctrl.getDroppedBatches().length, 0);
    } finally {
      ctrl.detach();
    }
  });

  it('ignores left sidebar drops while silent guard prevents external navigation', () => {
    const dom = buildFixtureDom();
    const ctrl = mountController(dom);
    try {
      const sidebarItem = ctrl.doc.getElementById('sidebar-item')!;
      const file = new ctrl.win.File(['x'], 'side.pdf', { type: 'application/pdf' });

      const over = makeDragEvent(ctrl.win, 'dragover');
      sidebarItem.dispatchEvent(over.event);
      assert.equal(over.event.defaultPrevented, true);
      assert.equal(over.dataTransfer.dropEffect, 'none');
      assert.equal(ctrl.getDragActive(), false);

      const drop = makeDragEvent(ctrl.win, 'drop', { files: [file] });
      sidebarItem.dispatchEvent(drop.event);
      assert.equal(drop.event.defaultPrevented, true);
      assert.equal(ctrl.getDragActive(), false);
      assert.equal(ctrl.getDroppedBatches().length, 0);
    } finally {
      ctrl.detach();
    }
  });

  it('delivers dropped files inside conversation when allowed and blocks when disabled', () => {
    const dom = buildFixtureDom();
    const allowed = mountController(dom, { canAcceptDrop: true });
    const file = new allowed.win.File(['img'], 'ok.png', { type: 'image/png' });
    try {
      const conv = allowed.doc.getElementById('conv-scroll')!;
      const over = makeDragEvent(allowed.win, 'dragover');
      conv.dispatchEvent(over.event);
      assert.equal(over.dataTransfer.dropEffect, 'copy');
      assert.equal(allowed.getDragActive(), true);

      const drop = makeDragEvent(allowed.win, 'drop', { files: [file] });
      conv.dispatchEvent(drop.event);
      assert.equal(allowed.getDragActive(), false);
      assert.equal(allowed.getDroppedBatches().length, 1);
      assert.equal(allowed.getDroppedBatches().at(0)?.at(0)?.name ?? null, 'ok.png');
    } finally {
      allowed.detach();
    }

    const blocked = mountController(dom, { canAcceptDrop: false });
    try {
      const conv = blocked.doc.getElementById('conv-scroll')!;
      const over = makeDragEvent(blocked.win, 'dragover');
      conv.dispatchEvent(over.event);
      assert.equal(over.dataTransfer.dropEffect, 'none');
      assert.equal(blocked.getDragActive(), true);

      const drop = makeDragEvent(blocked.win, 'drop', { files: [file] });
      conv.dispatchEvent(drop.event);
      assert.equal(blocked.getDragActive(), false);
      assert.equal(blocked.getDroppedBatches().length, 0);
    } finally {
      blocked.detach();
    }
  });

  it('resets active drag state on Escape, blur, and dragend without intercepting non-file drags', () => {
    const dom = buildFixtureDom();
    const ctrl = mountController(dom);
    try {
      const conv = ctrl.doc.getElementById('conv-scroll')!;
      const sidebarItem = ctrl.doc.getElementById('sidebar-item')!;

      const textDrag = makeDragEvent(ctrl.win, 'dragover', { types: ['text/plain'] });
      sidebarItem.dispatchEvent(textDrag.event);
      assert.equal(textDrag.event.defaultPrevented, false);

      conv.dispatchEvent(makeDragEvent(ctrl.win, 'dragenter').event);
      assert.equal(ctrl.getDragActive(), true);
      ctrl.win.dispatchEvent(new ctrl.win.KeyboardEvent('keydown', { key: 'Escape' }));
      assert.equal(ctrl.getDragActive(), false);

      conv.dispatchEvent(makeDragEvent(ctrl.win, 'dragenter').event);
      assert.equal(ctrl.getDragActive(), true);
      ctrl.win.dispatchEvent(new ctrl.win.Event('blur'));
      assert.equal(ctrl.getDragActive(), false);

      conv.dispatchEvent(makeDragEvent(ctrl.win, 'dragenter').event);
      assert.equal(ctrl.getDragActive(), true);
      ctrl.win.dispatchEvent(new ctrl.win.Event('dragend'));
      assert.equal(ctrl.getDragActive(), false);
    } finally {
      ctrl.detach();
    }
  });

  it('avoids flicker on child dragleave with null relatedTarget when depth > 1', () => {
    const dom = buildFixtureDom();
    const ctrl = mountController(dom);
    try {
      const conv = ctrl.doc.getElementById('conv-scroll')!;
      const card = ctrl.doc.getElementById('composer-card')!;

      conv.dispatchEvent(makeDragEvent(ctrl.win, 'dragenter').event);
      card.dispatchEvent(makeDragEvent(ctrl.win, 'dragenter').event);
      assert.equal(ctrl.getDepth(), 2);
      assert.equal(ctrl.getDragActive(), true);

      card.dispatchEvent(makeDragEvent(ctrl.win, 'dragleave', { relatedTarget: null }).event);
      assert.equal(ctrl.getDepth(), 1);
      assert.equal(ctrl.getDragActive(), true);

      ctrl.scope!.dispatchEvent(makeDragEvent(ctrl.win, 'dragleave', { relatedTarget: null }).event);
      assert.equal(ctrl.getDepth(), 0);
      assert.equal(ctrl.getDragActive(), false);

      // Leaving a nested child (depth > 1) with null relatedTarget outside scope bounds resets immediately.
      Object.defineProperty(ctrl.scope!, 'getBoundingClientRect', {
        value: () => ({ left: 220, right: 560, top: 0, bottom: 800, width: 340, height: 800 }),
        configurable: true,
      });
      conv.dispatchEvent(makeDragEvent(ctrl.win, 'dragenter').event);
      card.dispatchEvent(makeDragEvent(ctrl.win, 'dragenter').event);
      assert.equal(ctrl.getDepth(), 2);
      const outLeave = makeDragEvent(ctrl.win, 'dragleave', { relatedTarget: null });
      Object.defineProperty(outLeave.event, 'clientX', { value: 640, configurable: true });
      card.dispatchEvent(outLeave.event);
      assert.equal(ctrl.getDepth(), 0);
      assert.equal(ctrl.getDragActive(), false);
    } finally {
      ctrl.detach();
    }
  });
});
