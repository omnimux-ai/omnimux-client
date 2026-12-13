import type { FeaturedAppListItem } from './featured-apps-data.js';

export declare const CREATIVE_TEMPLATES_SNAPSHOT_PATH: '/omnimux/templates/creative';
export declare function getFeaturedAppsList(): readonly FeaturedAppListItem[];
export declare function loadCreativeTemplates(options?: {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<readonly Record<string, unknown>[]>;
export declare function resetCreativeTemplates(): void;
