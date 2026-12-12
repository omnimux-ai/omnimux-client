export interface ComposerPrefillEntry {
  prompt: string;
  kind: 'image' | 'video';
  token: string;
}

export declare function queueComposerPrefill(input?: {
  prompt?: unknown;
  kind?: string;
  token?: string;
}): ComposerPrefillEntry | null;

export declare function peekComposerPrefill(): ComposerPrefillEntry | null;
export declare function takeComposerPrefill(token?: unknown): ComposerPrefillEntry | null;
export declare function subscribeComposerPrefill(
  listener: (entry: ComposerPrefillEntry | null) => void,
): () => void;
export declare function resetComposerPrefill(): void;
