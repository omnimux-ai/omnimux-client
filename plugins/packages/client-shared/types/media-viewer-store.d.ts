export declare const MEDIA_VIEWER_TAB_ID = 'omnimux:media-viewer';
export declare const MEDIA_VIEWER_STORAGE_KEY = 'omnimux:media-viewer:store:v1';
export declare const MAX_VIDEO_FRAME_NOTES = 12;

export interface MediaItem {
  id: string;
  sessionId?: string;
  timestamp: number;
  url: string;
  title?: string;
  type: 'image' | 'video' | string;
  status?: string;
  duration?: string;
  groupId?: string;
  aspectRatio?: string;
  [key: string]: any;
}

export interface AnnotationItem {
  id: string;
  index: number;
  xPercent: number;
  yPercent: number;
  text: string;
  status: 'draft' | 'saved';
  createdAt: number;
  sessionId?: string | null;
}

export interface GenerationTask {
  sessionId: string;
  requestId: string;
  status: string;
  media?: Array<Partial<MediaItem> & Record<string, any>>;
  [key: string]: any;
}

export interface FullscreenPreviewState {
  open: boolean;
  items: MediaItem[];
  activeId: string | null;
  source: string;
  sessionId: string | null;
  hostCount: number;
}

export interface OpenFullscreenPreviewInput {
  items?: Array<Partial<MediaItem> & { url?: string }>;
  item?: Partial<MediaItem> & { url?: string };
  activeId?: string | null;
  source?: string;
  sessionId?: string | null;
}

export interface VideoFrameNoteItem {
  id: string;
  mediaId: string;
  timestampSec: number;
  timecode: string;
  strokes: Array<Record<string, any>>;
  pins: Array<Record<string, any>>;
  comment: string;
  snapshotDataUrl: string | null;
  snapshotMime: string | null;
  tainted: boolean;
  fallbackHint: string;
  createdAt: number;
}

export interface MediaViewerState {
  mediaList: MediaItem[];
  activeId: string | null;
  layoutMode: '3col' | '2col' | string;
  zoom: number;
  isGenerating: boolean;
  generatingTask: any;
  generationTasks: GenerationTask[];
  isAnnotating: boolean;
  annotationsByMediaId: Record<string, AnnotationItem[]>;
  videoFrameNotesById?: Record<string, VideoFrameNoteItem[]>;
  fullscreenPreview: FullscreenPreviewState;
}

export interface MediaViewerStore {
  getSnapshot(): MediaViewerState;
  subscribe(listener: (state: MediaViewerState) => void): () => void;
  addMedia(item: Partial<MediaItem> & { url?: string }): MediaItem;
  updateMedia(id: string, patch: Partial<MediaItem>): MediaItem | null;
  registerFullscreenHost(): () => void;
  hasFullscreenHost(): boolean;
  openFullscreenPreview(payload?: OpenFullscreenPreviewInput): boolean;
  closeFullscreenPreview(): void;
  setFullscreenActiveId(id: string | null): void;
  appendFullscreenItem(item: Partial<MediaItem> & { url?: string }, options?: { activate?: boolean }): MediaItem | null;
  getMediaList(targetSessionId?: string): MediaItem[];
  setActiveId(id: string | null): void;
  setLayoutMode(mode: '3col' | '2col' | string): void;
  setZoom(zoom: number): void;
  cycleZoom(): void;
  updateGeneration(task: GenerationTask): void;
  setGenerating(isGenerating: boolean, generatingTask?: any): void;
  setAnnotating(enabled: boolean): void;
  getAnnotations(mediaId?: string | null): AnnotationItem[];
  addDraftAnnotation(mediaId: string, coords: { xPercent: number; yPercent: number }): AnnotationItem | null;
  bindComposerSession(sessionId?: string | null): void;
  removeSubmittedComments(sessionId: string, ids: string[]): void;
  commitAnnotation(mediaId: string, annotationId: string, text?: string): void;
  cancelDraftAnnotation(mediaId: string, annotationId?: string): void;
  removeAnnotation(mediaId: string, annotationId: string): void;
  clearAnnotations(mediaId: string): void;
  getVideoFrameNotes(mediaId?: string | null): VideoFrameNoteItem[];
  addVideoFrameNote(mediaId: string, note: Partial<VideoFrameNoteItem>): { ok: true; note: VideoFrameNoteItem } | { ok: false; error: string };
  updateVideoFrameNote(mediaId: string, noteId: string, patch: Partial<VideoFrameNoteItem>): VideoFrameNoteItem | null;
  removeVideoFrameNote(mediaId: string, noteId: string): boolean;
  clearVideoFrameNotes(mediaId: string): void;
  formatAnnotationsPrompt(mediaId: string): string;
}

export declare function clearPersistedMediaViewerStore(): void;
export declare function createMediaViewerStore(initialState?: Partial<MediaViewerState>): MediaViewerStore;
export declare function getGlobalMediaViewerStore(): MediaViewerStore;
