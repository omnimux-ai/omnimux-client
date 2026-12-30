import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  createAttachmentCardElement,
  hideNativeMessageAttachments,
  scanAndEnhanceUserAttachments,
} from './userMessageAttachmentsEnhancer.ts';
import { submittedAttachmentStore } from './submittedAttachmentStore.ts';
import type { ConversationAttachment } from './types.ts';

describe('userMessageAttachmentsEnhancer', () => {
  it('creates media card for image attachment', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const doc = dom.window.document;

    const imgAtt: ConversationAttachment = {
      id: 'att-1',
      fingerprint: 'fp-1',
      sessionId: 'sess-1',
      sourcePlugin: 'omnimux-assets',
      kind: 'image',
      entityId: 'ast-yuna',
      title: '科技Vlogger-Yuna',
      extension: 'JPG',
      relativePath: 'data/files/yuna.jpg',
      previewUrl: 'https://example.com/yuna.jpg',
      status: 'ready',
      createdAt: 100,
    };

    const card = createAttachmentCardElement(imgAtt, doc);
    assert.ok(card.classList.contains('omx-user-att-card--media'));
    assert.equal(card.title, '科技Vlogger-Yuna');
    const img = card.querySelector('img');
    assert.ok(img);
    assert.equal(img.src, 'https://example.com/yuna.jpg');
  });

  it('creates video card with play badge and duration', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const doc = dom.window.document;

    const vidAtt: ConversationAttachment = {
      id: 'att-2',
      fingerprint: 'fp-2',
      sessionId: 'sess-1',
      sourcePlugin: 'omnimux-workflow',
      kind: 'video',
      entityId: 'vid-demo',
      title: '爆款开场.mp4',
      extension: 'MP4',
      relativePath: 'assets/shot1.mp4',
      duration: '0:35',
      status: 'ready',
      createdAt: 100,
    };

    const card = createAttachmentCardElement(vidAtt, doc);
    assert.ok(card.classList.contains('omx-user-att-card--media'));
    assert.ok(card.querySelector('.omx-user-att-play-badge'));
    const dur = card.querySelector('.omx-user-att-duration');
    assert.ok(dur);
    assert.equal(dur.textContent, '0:35');
  });

  it('creates product card with thumbnail for product attachment', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const doc = dom.window.document;

    const prodAtt: ConversationAttachment = {
      id: 'att-3',
      fingerprint: 'fp-3',
      sessionId: 'sess-1',
      sourcePlugin: 'omnimux-products',
      kind: 'product',
      entityId: 'prd-01',
      title: '5ml便携迷你香水喷雾瓶',
      extension: 'JSON',
      relativePath: 'products/prd-01.json',
      previewUrl: 'https://example.com/perfume.jpg',
      status: 'ready',
      createdAt: 100,
    };

    const card = createAttachmentCardElement(prodAtt, doc);
    assert.ok(card.classList.contains('omx-user-att-card--product'));
    assert.equal(card.querySelector('.omx-user-att-card__name')?.textContent, '5ml便携迷你香水喷雾瓶');
    assert.equal(card.querySelector('img')?.src, 'https://example.com/perfume.jpg');
    assert.ok(card.querySelector('.omx-user-att-card__badge'));
  });

  it('creates file capsule for documents and tables', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const doc = dom.window.document;

    const fileAtt: ConversationAttachment = {
      id: 'att-4',
      fingerprint: 'fp-4',
      sessionId: 'sess-1',
      sourcePlugin: 'omnimux-assets',
      kind: 'document',
      entityId: 'doc-01',
      title: '商品营销策划案',
      extension: 'DOCX',
      relativePath: 'docs/plan.docx',
      status: 'ready',
      createdAt: 100,
    };

    const card = createAttachmentCardElement(fileAtt, doc);
    assert.ok(card.classList.contains('omx-user-att-card--file'));
    assert.equal(card.querySelector('.omx-user-att-ext-badge')?.textContent, 'DOCX');
    assert.equal(card.querySelector('.omx-user-att-title')?.textContent, '商品营销策划案');
  });

  it('mounts attachments rail right above user message bubble', () => {
    const dom = new JSDOM(`
      <div class="conversation">
        <div class="userRow">
          <div class="userStack">
            <div class="bubble">解释下你看到的信息</div>
          </div>
        </div>
      </div>
    `);
    const doc = dom.window.document;

    // 预先记录本次会话提交
    submittedAttachmentStore.record('sess-test', '解释下你看到的信息', [
      {
        id: 'att-yuna',
        fingerprint: 'fp-y',
        sessionId: 'sess-test',
        sourcePlugin: 'omnimux-assets',
        kind: 'image',
        entityId: 'ast-yuna',
        title: '科技Vlogger Yuna',
        extension: 'JPG',
        relativePath: 'data/files/yuna.jpg',
        status: 'ready',
        createdAt: 100,
      },
    ]);

    // 模拟 currentSessionId
    globalThis.window = dom.window as any;
    (dom.window as any).__omnimuxWorkbench = {
      getSnapshot: () => ({ sessionId: 'sess-test' }),
    };

    const count = scanAndEnhanceUserAttachments(doc.body);
    assert.equal(count, 1, '应成功增强 1 个气泡');

    const bubble = doc.querySelector('.bubble')!;
    const parent = bubble.parentElement!;
    const rail = parent.querySelector('.omx-user-attachments-rail')!;
    assert.ok(rail, '气泡上方必须挂载附件导轨');
    assert.equal(rail.nextElementSibling, bubble, '导轨必须位于消息卡片上方');
    assert.equal(rail.querySelectorAll('.omx-user-att-card').length, 1);

    // 验证幂等：再次扫描不重复插入
    const secondCount = scanAndEnhanceUserAttachments(doc.body);
    assert.equal(secondCount, 0);
    assert.equal(parent.querySelectorAll('.omx-user-attachments-rail').length, 1);

    delete (globalThis as any).window;
  });

  it('hides official data-message-attachments when OmniMux rail is mounted', () => {
    const dom = new JSDOM(`
      <div class="conversation">
        <div class="userRow">
          <div class="userStack">
            <div class="attachmentRow" data-message-attachments>
              <img src="https://example.com/native-large.jpg" alt="native" />
            </div>
            <div class="bubble">复刻这条爆款视频</div>
          </div>
        </div>
      </div>
    `);
    const doc = dom.window.document;

    submittedAttachmentStore.record('sess-hide', '复刻这条爆款视频', [
      {
        id: 'att-yuna',
        fingerprint: 'fp-y',
        sessionId: 'sess-hide',
        sourcePlugin: 'omnimux-assets',
        kind: 'image',
        entityId: 'ast-yuna',
        title: '科技Vlogger-粉衣女郎Yuna',
        extension: 'JPG',
        relativePath: 'data/files/yuna.jpg',
        previewUrl: 'https://example.com/yuna.jpg',
        status: 'ready',
        createdAt: 100,
      },
    ]);

    globalThis.window = dom.window as any;
    (dom.window as any).__omnimuxWorkbench = {
      getSnapshot: () => ({ sessionId: 'sess-hide' }),
    };

    const count = scanAndEnhanceUserAttachments(doc.body);
    assert.equal(count, 1);

    const native = doc.querySelector('[data-message-attachments]') as HTMLElement;
    assert.ok(native);
    assert.equal(native.getAttribute('data-omx-native-attachments-hidden'), 'true');
    assert.ok(doc.querySelector('.omx-user-attachments-rail'));
    assert.equal(doc.querySelectorAll('.omx-user-att-card').length, 1);

    // 幂等：再次隐藏不重复副作用
    assert.equal(hideNativeMessageAttachments(native.parentElement!), 0);

    delete (globalThis as any).window;
  });
});

describe('multimodal asset rendering', () => {
  it('renders an image thumbnail for an asset row carrying an image preview', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const doc = dom.window.document;
    const att = {
      id: 'att-elf', fingerprint: 'fp-elf', sessionId: 'sess-1', sourcePlugin: 'omnimux-assets',
      kind: 'asset', entityId: 'audio-elf-archer', title: 'Elf Archer', extension: 'AUDIO',
      relativePath: '', previewUrl: 'https://cdn.example.test/elf-cover.jpg', status: 'ready', createdAt: 1,
    } as ConversationAttachment;
    const card = createAttachmentCardElement(att, doc);
    assert.ok(card.classList.contains('omx-user-att-card--media'));
    assert.ok(card.querySelector('img'));
  });

  it('keeps a pure audio asset (no image preview) as an AUDIO pill', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const doc = dom.window.document;
    const att = {
      id: 'att-a', fingerprint: 'fp-a', sessionId: 'sess-1', sourcePlugin: 'omnimux-assets',
      kind: 'asset', entityId: 'audio-1', title: 'voice', extension: 'AUDIO',
      relativePath: '', previewUrl: '/omnimux/assets/cloud/media?id=audio-1&which=cover', status: 'ready', createdAt: 1,
    } as ConversationAttachment;
    const card = createAttachmentCardElement(att, doc);
    assert.ok(card.classList.contains('omx-user-att-card--file'));
    assert.equal(card.querySelector('.omx-user-att-ext-badge')?.textContent, 'AUDIO');
  });

  it('renders <video> for submitted video stream attachment and dispatches preview event on click / Enter', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const doc = dom.window.document;
    const events: any[] = [];
    dom.window.addEventListener('omnimux:attachments:preview', (event: any) => {
      events.push(event.detail);
    });

    const att = {
      id: 'att-vid-stream',
      fingerprint: 'fp-vid-stream',
      sessionId: 'sess-9',
      sourcePlugin: 'omnimux-workflow',
      kind: 'video',
      entityId: 'node-v9',
      title: '成片.mp4',
      extension: 'MP4',
      relativePath: '/omnimux-workflow/media/clip.mp4',
      previewUrl: '/api/local-file?path=%2Ftmp%2Fclip.mp4',
      duration: '0:18',
      status: 'ready',
      createdAt: 2,
      metadata: { prompt: '电影级夜景雨滴' },
    } as ConversationAttachment;

    const card = createAttachmentCardElement(att, doc, 'sess-9');
    const video = card.querySelector('video');
    assert.ok(video, 'submitted video stream must render <video>, not <img>');
    assert.equal(card.querySelector('img'), null);
    assert.equal(video.getAttribute('src'), '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fclip.mp4#t=0.001');
    assert.ok(card.classList.contains('omx-user-att-card--clickable'));

    card.click();
    assert.equal(events.length, 1);
    assert.equal(events[0].sessionId, 'sess-9');
    assert.equal(events[0].target.source, 'submitted');
    assert.equal(events[0].target.mediaKind, 'video');
    assert.match(events[0].target.textContent || '', /电影级夜景雨滴/);

    card.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(events.length, 2);

    const docAtt = {
      id: 'att-doc-sub',
      fingerprint: 'fp-doc-sub',
      sessionId: 'sess-9',
      sourcePlugin: 'omnimux-workflow',
      kind: 'document',
      entityId: 'node-txt-9',
      title: '分镜旁白.md',
      extension: 'MD',
      relativePath: 'assets/texts/node-txt-9.md',
      status: 'ready',
      createdAt: 3,
      metadata: { textPreview: '第一幕旁白内容' },
    } as ConversationAttachment;
    const docCard = createAttachmentCardElement(docAtt, doc, 'sess-9');
    docCard.click();
    assert.equal(events.length, 3, 'file capsule click must dispatch preview event exactly once');
    assert.equal(events[2].target.mediaKind, 'text');
    assert.equal(events[2].target.textContent, '第一幕旁白内容');
  });

  it('renders dedicated folder micro-card with icon and 文件夹 label', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    const doc = dom.window.document;
    const folderAtt: ConversationAttachment = {
      id: 'att-folder-sub',
      fingerprint: 'fp-folder-sub',
      sessionId: 'sess-9',
      sourcePlugin: 'omnimux',
      kind: 'folder',
      entityId: '/Users/demo/磁力片小课堂-第1期',
      title: '磁力片小课堂-第1期',
      extension: 'FOLDER',
      relativePath: '/Users/demo/磁力片小课堂-第1期',
      status: 'ready',
      createdAt: 4,
      metadata: { isDirectory: true },
    };
    const card = createAttachmentCardElement(folderAtt, doc, 'sess-9');
    assert.ok(card.classList.contains('omx-user-att-card--folder'));
    assert.equal(card.getAttribute('data-omnimux-attachment-kind'), 'folder');
    assert.ok(card.querySelector('.omx-user-att-card__folder-icon svg'));
    assert.equal(card.querySelector('.omx-user-att-card__name')?.textContent, '磁力片小课堂-第1期');
    assert.equal(card.querySelector('.omx-user-att-card__badge')?.textContent, '文件夹');
  });
});
