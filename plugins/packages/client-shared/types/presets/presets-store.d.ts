import type { CreativePresetItem } from './catalog.js';

export type CreativeDimension = 'format' | 'hook' | 'style';

export interface PresetsState {
  readonly format: CreativePresetItem | null;
  readonly hook: CreativePresetItem | null;
  readonly style: CreativePresetItem | null;
}

export interface CreativePresetsStore {
  getSnapshot(sessionId?: string): PresetsState;
  subscribe(sessionId: string, listener: () => void): () => void;
  setPreset(sessionId: string, dimension: CreativeDimension, item: CreativePresetItem | null): void;
  removePreset(sessionId: string, dimension: CreativeDimension): void;
  setAllPresets(sessionId: string, state: Partial<PresetsState> | null): void;
  clearPresets(sessionId?: string): void;
  hasAnyPreset(sessionId?: string): boolean;
}

export declare function getCreativePresetsStore(): CreativePresetsStore;
