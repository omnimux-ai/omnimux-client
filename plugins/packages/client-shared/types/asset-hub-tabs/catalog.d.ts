export interface SharedPrimaryTab {
  readonly id: 'featured' | 'assets' | 'inspiration' | 'products' | 'trending' | 'skills';
  readonly nameZh: string;
  readonly nameEn: string;
  readonly iconName: string;
}

export interface SharedSubCategory {
  readonly id: string;
  readonly nameZh: string;
  readonly nameEn: string;
}

export type SharedPrimaryTabId = SharedPrimaryTab['id'];

export declare const SHARED_PRIMARY_TABS: readonly SharedPrimaryTab[];
export declare const SHARED_SUB_CATEGORIES: Readonly<Record<SharedPrimaryTabId, readonly SharedSubCategory[]>>;
export declare const SHARED_I18N_SPEC: Readonly<{
  primaryTabs: Readonly<Record<SharedPrimaryTabId, string>>;
  primaryTabsEn: Readonly<Record<SharedPrimaryTabId, string>>;
  actions: Readonly<{
    fullscreen: string;
    exitFullscreen: string;
    collapse: string;
    upload: string;
    addProduct: string;
    clearSearch: string;
    retry: string;
  }>;
  actionsEn: Readonly<{
    fullscreen: string;
    exitFullscreen: string;
    collapse: string;
    upload: string;
    addProduct: string;
    clearSearch: string;
    retry: string;
  }>;
  searchPlaceholder: string;
  searchPlaceholderEn: string;
  empty: Readonly<Record<SharedPrimaryTabId | 'search' | 'error', string>>;
  emptyEn: Readonly<Record<SharedPrimaryTabId | 'search' | 'error', string>>;
}>;
export declare const CLOUD_CATEGORY_MAP: Readonly<{
  trending: Readonly<Record<string, string>>;
}>;

export declare function isValidPrimaryTab(tabId: string): tabId is SharedPrimaryTabId;
export declare function getPrimaryTabTitle(tabId: string, isEn?: boolean): string;
export declare function getSubCategoriesForTab(tabId: string): readonly SharedSubCategory[];
export declare function resolveCloudCategory(subCategoryId?: string | null, tabId?: string): string | undefined;
