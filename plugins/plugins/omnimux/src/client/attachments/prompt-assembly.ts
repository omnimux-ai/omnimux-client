import type { ConversationAttachment } from './types.ts';
import { getGlobalShadowContextStore, type StoredShadowContext } from '../reference/shadow-context.ts';

const KIND_LABELS: Record<string, string> = {
  table: '表格',
  video: '视频',
  image: '图像',
  audio: '音频',
  document: '文档',
  canvas: '工作流',
  asset: '资产',
  product: '产品',
  inspiration: '灵感',
  folder: '文件夹',
};

/**
 * 格式化路径或虚拟引用为标准 DSH @引用语法；保留 POSIX 绝对路径前导 `/`。
 */
export function formatPathReference(relativePath: string): string {
  if (!relativePath) return '';
  const slashed = relativePath.replace(/\\/g, '/');
  if (!slashed || /^\/+$/.test(slashed)) return '';
  if (slashed.startsWith('@')) {
    if (slashed.startsWith('@"') && slashed.endsWith('"')) return slashed;
    const inner = slashed.slice(1);
    if (!inner || /^\/+$/.test(inner)) return '';
    return /\s/.test(inner) ? `@"${inner}"` : slashed;
  }
  // 保留绝对路径前导斜杠（合并重复斜杠），避免把 /Users/... 破坏为 @Users/...
  const normalized = slashed.startsWith('/') ? slashed.replace(/^\/+/, '/') : slashed;
  if (!normalized) return '';
  if (/\s/.test(normalized)) {
    return `@"${normalized}"`;
  }
  return `@${normalized}`;
}

/**
 * 组装单个附件的 Markdown 描述行
 */
function attachmentPaths(att: ConversationAttachment): string[] {
  const extra = att.metadata && Array.isArray(att.metadata.files)
    ? att.metadata.files.filter((row): row is string => typeof row === 'string' && row.length > 0)
    : [];
  if (extra.length > 0) return extra;
  return att.relativePath ? [att.relativePath] : [];
}

/**
 * Format a folder path with a single trailing slash using DSH `@path/` grammar.
 */
export function formatFolderPathReference(rawPath: string): string {
  if (!rawPath) return '';
  const slashed = rawPath.replace(/\\/g, '/').trim();
  if (!slashed) return '';
  if (/^\/+$/.test(slashed)) return '@/';
  const normalized = slashed.startsWith('/') ? slashed.replace(/^\/+/, '/') : slashed;
  const withSlash = `${normalized.replace(/\/+$/, '')}/`;
  return /\s/.test(withSlash) ? `@"${withSlash}"` : `@${withSlash}`;
}

export function formatAttachmentLine(
  att: ConversationAttachment,
  shadowMap?: Map<string, StoredShadowContext>
): string {
  if (att.kind === 'folder') {
    const folderRef = formatFolderPathReference(att.relativePath || att.absolutePath || '');
    return folderRef ? `- [文件夹] ${att.title}: ${folderRef}` : `- [文件夹] ${att.title}`;
  }
  const kindLabel = KIND_LABELS[att.kind] || '文件';
  const ext = att.extension || 'FILE';
  const durationPart = att.duration ? `, ${att.duration}` : '';
  const paths = attachmentPaths(att);

  let header = '';
  if (paths.length <= 1) {
    const formattedRef = formatPathReference(paths[0]) || formatPathReference(att.relativePath);
    const pathRef = formattedRef || (att.previewUrl ? att.previewUrl : '');
    header = `- [${kindLabel}] ${att.title} (\`${ext}\`${durationPart}): ${pathRef}`;
  } else {
    const validLines = paths
      .map((rel) => formatPathReference(rel))
      .filter(Boolean)
      .map((ref) => `  - ${ref}`);
    if (validLines.length === 0 && att.previewUrl) {
      header = `- [${kindLabel}] ${att.title} (\`${ext}\`${durationPart}): ${att.previewUrl}`;
    } else {
      header = `- [${kindLabel}] ${att.title} (\`${ext}\`${durationPart}):\n${validLines.join('\n')}`;
    }
  }

  // 场景上下文注入 (若有)：仅供 Agent 模型感知，在前端气泡中被整体剥离隐藏
  const shadow = shadowMap?.get(att.entityId) || (att.metadata?.summary ? {
    entityId: att.entityId,
    context: {
      scene: att.metadata.scene as any,
      summary: att.metadata.summary as string,
      metadata: att.metadata,
    },
    registeredAt: 0,
  } : undefined);

  if (shadow?.context) {
    const subLines: string[] = [];
    if (shadow.context.scene) {
      subLines.push(`  * 场景: ${shadow.context.scene}`);
    }
    if (shadow.context.summary) {
      subLines.push(`  * 简述: ${shadow.context.summary}`);
    }
    if (subLines.length > 0) {
      header = `${header}\n${subLines.join('\n')}`;
    }
  }

  return header;
}

/**
 * 组装结构化上下文附着块
 */
export function buildAttachedContextBlock(
  attachments: readonly ConversationAttachment[],
  sessionId?: string
): string {
  if (!attachments || attachments.length === 0) {
    return '';
  }

  let shadowMap: Map<string, StoredShadowContext> | undefined;
  if (sessionId) {
    try {
      const shadowStore = getGlobalShadowContextStore();
      const shadowList = shadowStore.getSnapshot(sessionId);
      if (shadowList.length > 0) {
        shadowMap = new Map(shadowList.map((item) => [item.entityId, item]));
      }
    } catch {
      // ignore
    }
  }

  const lines = attachments.map((att) => formatAttachmentLine(att, shadowMap));
  return `\n\n---\n### 会话关联上下文 (Attached Context):\n${lines.join('\n')}`;
}

/**
 * 将用户 Prompt 正文与关联附件组合为最终提交内容
 */
export function assemblePromptWithAttachments(
  userPrompt: string,
  attachments: readonly ConversationAttachment[],
  sessionId?: string
): string {
  const trimmed = userPrompt || '';
  if (!attachments || attachments.length === 0) {
    return trimmed;
  }

  const contextBlock = buildAttachedContextBlock(attachments, sessionId);
  return `${trimmed}${contextBlock}`;
}
