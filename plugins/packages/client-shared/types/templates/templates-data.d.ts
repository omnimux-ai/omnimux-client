import type { FeaturedAppListItem } from './featured-apps-data.js';
import type { SharedPrimaryTab, SharedPrimaryTabId, SharedSubCategory } from '../asset-hub-tabs/catalog.js';

export interface TemplateCategorySpec {
  readonly slug: string;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly iconName: string;
  readonly descZh?: string;
  readonly isNonTemplate?: boolean;
}

export interface TemplateShelfConfig {
  readonly slug: string;
  readonly titleZh: string;
  readonly titleEn: string;
  readonly subtitleZh: string;
  readonly targetCategory: string;
  readonly type: 'app' | 'skills' | 'template';
}

export declare const FEATURED_APPS_LIST: readonly FeaturedAppListItem[];
export declare function selectShelfItemsFrom(
  list: readonly Record<string, unknown>[],
  shelfSlug: string,
  limit?: number,
): Record<string, unknown>[];
export declare const EXPLORE_PRIMARY_TABS: readonly SharedPrimaryTab[];
export declare const EXPLORE_SUB_CATEGORIES: Readonly<Record<SharedPrimaryTabId, readonly SharedSubCategory[]>>;
export declare const TEMPLATE_CATEGORIES: readonly TemplateCategorySpec[];
export declare const SHELVES_CONFIG: readonly TemplateShelfConfig[];
export declare function resolveLocalizedTemplate(
  item: Record<string, unknown> | null | undefined,
  locale?: string,
): { title: string; prompt: string };
