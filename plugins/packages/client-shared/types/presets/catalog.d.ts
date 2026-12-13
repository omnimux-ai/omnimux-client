export interface CreativePresetItem extends Record<string, unknown> {
  id: string;
  categorySlug: string;
  categoryName: string;
  categoryNameZh: string;
  title: string;
  titleZh: string;
  description: string;
  prompt?: string;
  durationSeconds?: number;
  videoPath?: string;
  posterPath?: string;
}

export declare const CREATIVE_HOOKS: readonly CreativePresetItem[];
export declare const CREATIVE_VISUAL_STYLES: readonly CreativePresetItem[];
export declare const CREATIVE_VIDEO_FORMATS: readonly CreativePresetItem[];
