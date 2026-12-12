export type AttachmentKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'table'
  | 'document'
  | 'canvas'
  | 'asset'
  | 'product'
  | 'inspiration';

export type AttachmentSourcePlugin =
  | 'omnimux'
  | 'omnimux-workflow'
  | 'omnimux-assets'
  | 'omnimux-products'
  | 'omnimux-inspiration'
  | 'omnimux-clip';

export type AttachmentStatus = 'ready' | 'missing' | 'stale';

export type DraftFileUpload =
  | { readonly status: 'uploading'; readonly loaded: number; readonly total?: number }
  | { readonly status: 'ready'; readonly receiptId: string; readonly file: unknown }
  | { readonly status: 'error'; readonly message: string };

export interface ConversationAttachment {
  id: string;
  fingerprint: string;
  sessionId: string;
  sourcePlugin: AttachmentSourcePlugin;
  kind: AttachmentKind;
  entityId: string;
  title: string;
  extension: string;
  relativePath: string;
  absolutePath?: string;
  previewUrl?: string;
  duration?: string;
  status: AttachmentStatus;
  metadata?: Record<string, unknown>;
  createdAt: number;
}

export interface AttachmentPayload {
  sourcePlugin: AttachmentSourcePlugin;
  kind: AttachmentKind;
  entityId: string;
  title: string;
  extension?: string;
  relativePath: string;
  absolutePath?: string;
  previewUrl?: string;
  duration?: string;
  metadata?: Record<string, unknown>;
}

export declare const MAX_ATTACHMENTS_PER_SESSION = 20;

export interface AddAttachmentResult {
  ok: boolean;
  reason?: 'duplicate' | 'quota-exceeded' | 'invalid-payload';
  attachment?: ConversationAttachment;
}

export interface AttachmentStore {
  getSnapshot(sessionId: string): readonly ConversationAttachment[];
  subscribe(sessionId: string, listener: () => void): () => void;
  addAttachment(sessionId: string, payload: AttachmentPayload): AddAttachmentResult;
  removeAttachment(sessionId: string, attachmentId: string): void;
  clear(sessionId: string): void;
  getActiveSessionId(): string;
  setActiveSessionId(sessionId: string): void;
  claimPendingAttachments(targetSessionId: string): number;
  installGlobalEvents(): () => void;
  subscribeRoster(listener: () => void): () => void;
}

export declare function normalizeAttachmentPreviewUrl(raw: unknown): string;
export declare function inferExtension(title: string, relativePath: string, explicitExt?: string): string;
export declare function generateFingerprint(payload: AttachmentPayload): string;
export declare function createAttachmentStore(): AttachmentStore;
export declare function getGlobalAttachmentStore(): AttachmentStore;
