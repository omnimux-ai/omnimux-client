/**
 * 将视频多帧批注或静态图标注原子回传到主对话。
 *
 * 协议：
 * 1. 先检查 `window.__omnimuxComposerFiles[sessionId].remainingCapacity()`，超限时显式报错且不截断；
 * 2. 通过 `filesBridge.add(files)` 注入真实 PNG File 数组；
 * 3. 通过 `window.__omnimuxComposerActions.appendText(prompt)` 尾追加结构化指令（保留既有 @ /skill 芯片）；
 * 4. 若草稿追加失败，立即调用 `filesBridge.removeByNames(names)` 原子回滚已注入附件并暴露明确原因。
 */

import { dataUrlToPngFile, formatMultiframeChatPrompt } from './annotation-canvas.js';

function sanitizeFileToken(value) {
  return String(value || '00-00-0')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || '0';
}

function buildVideoFrameFileName(timecode, index) {
  const token = sanitizeFileToken(timecode).replace(/:/g, 'm');
  return `frame-${token}-${index}.png`;
}

function readFilesBridge(windowObj, sessionId) {
  const table = windowObj?.__omnimuxComposerFiles;
  if (!table || typeof table !== 'object') return null;
  const entry = sessionId ? table[sessionId] : null;
  return entry && typeof entry.add === 'function' ? entry : null;
}

function readComposerActions(windowObj) {
  const actions = windowObj?.__omnimuxComposerActions;
  return actions && typeof actions === 'object' ? actions : null;
}

/**
 * @param {{
 *   windowObj?: any,
 *   sessionId?: string | null,
 *   mediaType?: 'image' | 'video',
 *   title?: string,
 *   frameNotes?: Array<any>,
 *   imageComposite?: { dataUrl: string | null, mime: string | null, tainted?: boolean, fallbackHint?: string } | null,
 *   imageStrokes?: Array<any>,
 *   imagePins?: Array<any>,
 *   noteText?: string,
 * }} input
 * @returns {Promise<{ ok: boolean, error?: string, attachedFilesCount?: number, degradedFramesCount?: number, rolledBack?: boolean }>}
 */
export async function sendNotesToChat(input = {}) {
  const windowObj = input.windowObj ?? (typeof window !== 'undefined' ? window : null);
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
  if (!sessionId) {
    return { ok: false, error: '当前未关联活动会话，无法回传到对话' };
  }

  const filesBridge = readFilesBridge(windowObj, sessionId);
  const composerActions = readComposerActions(windowObj);
  if (!composerActions || typeof composerActions.appendText !== 'function') {
    return { ok: false, error: '主对话输入框未就绪，无法追加批注文本' };
  }

  const mediaType = input.mediaType === 'video' ? 'video' : 'image';
  const frameNotes = Array.isArray(input.frameNotes) ? input.frameNotes : [];
  const imageStrokes = Array.isArray(input.imageStrokes) ? input.imageStrokes : [];
  const imagePins = Array.isArray(input.imagePins) ? input.imagePins : [];

  const filesToAttach = [];
  let degradedFramesCount = 0;

  if (mediaType === 'video') {
    if (frameNotes.length === 0) {
      return { ok: false, error: '请先定格至少 1 帧批注后再回传' };
    }
    frameNotes.forEach((note, idx) => {
      if (note?.snapshotDataUrl) {
        const fileName = buildVideoFrameFileName(note.timecode, idx + 1);
        const file = dataUrlToPngFile(note.snapshotDataUrl, fileName);
        if (file) filesToAttach.push(file);
        else degradedFramesCount += 1;
      } else {
        degradedFramesCount += 1;
      }
    });
  } else {
    const composite = input.imageComposite;
    if (composite?.dataUrl) {
      const file = dataUrlToPngFile(composite.dataUrl, 'image-annotated-1.png');
      if (file) filesToAttach.push(file);
      else degradedFramesCount += 1;
    } else if (composite?.tainted) {
      degradedFramesCount += 1;
    }
  }

  const promptText = formatMultiframeChatPrompt({
    title: input.title,
    mediaType,
    frameNotes,
    imageStrokes,
    imagePins,
    tainted: mediaType === 'image' ? Boolean(input.imageComposite?.tainted) : false,
    noteText: input.noteText,
  });

  if (!promptText) {
    return { ok: false, error: '没有可回传的批注内容' };
  }

  const injectedNames = [];
  if (filesToAttach.length > 0) {
    if (!filesBridge) {
      return { ok: false, error: '主对话附件栏未就绪，请先回到会话视图后重试' };
    }
    if (typeof filesBridge.remainingCapacity === 'function') {
      const remaining = filesBridge.remainingCapacity();
      if (remaining !== null && Number.isFinite(remaining) && filesToAttach.length > remaining) {
        return {
          ok: false,
          error: `附件剩余容量不足（当前最多可再添加 ${remaining} 张，本次需要 ${filesToAttach.length} 张）`,
        };
      }
    }
    const addRes = await filesBridge.add(filesToAttach);
    if (!addRes?.ok) {
      return {
        ok: false,
        error: addRes?.message || '标注截图注入主对话附件栏失败，已取消追加文本',
      };
    }
    for (const file of filesToAttach) {
      if (file?.name) injectedNames.push(file.name);
    }
  }

  const appendRes = composerActions.appendText(promptText);
  if (!appendRes?.ok) {
    let rolledBack = false;
    if (injectedNames.length > 0 && typeof filesBridge?.removeByNames === 'function') {
      const rb = filesBridge.removeByNames(injectedNames);
      rolledBack = Boolean(rb?.ok);
    }
    const baseErr = appendRes?.reason === 'chips-require-insert-text'
      ? '当前草稿包含引用芯片且宿主不支持安全追加，已取消写入'
      : `批注文本追加失败（${appendRes?.reason || '未知原因'}）`;
    const suffix = injectedNames.length > 0
      ? (rolledBack ? '，已回滚刚才附加的截图' : '，请手动移除已附加的截图')
      : '';
    return { ok: false, error: `${baseErr}${suffix}`, rolledBack };
  }

  return {
    ok: true,
    attachedFilesCount: injectedNames.length,
    degradedFramesCount,
  };
}
