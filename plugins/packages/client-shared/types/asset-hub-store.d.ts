import type { SHARED_I18N_SPEC, SharedPrimaryTabId } from './asset-hub-tabs/catalog.js';

export declare const ASSET_HUB_TAB_ID = 'omnimux:asset-hub';
export declare const PRIMARY_TABS: readonly SharedPrimaryTabId[];
export declare const SECONDARY_FILTER_WHITELIST: Readonly<Record<SharedPrimaryTabId, readonly string[]>>;
export declare const ASSET_HUB_I18N_SPEC: typeof SHARED_I18N_SPEC;

export interface AssetHubNavState {
  activeTab: SharedPrimaryTabId;
  secondaryFilters: Record<SharedPrimaryTabId, string>;
  searchQuery: string;
  isFullscreen: boolean;
}

export interface AssetHubNavStore {
  getSnapshot(): AssetHubNavState;
  subscribe(listener: () => void): () => void;
  setActiveTab(tab: string): void;
  setSecondaryFilter(tab: string, filter: string): void;
  setSearchQuery(query: unknown): void;
  setIsFullscreen(isFullscreen: unknown): void;
  reset(): void;
}

export declare function createAssetHubNavStore(): AssetHubNavStore;
export declare function getGlobalAssetHubNavStore(): AssetHubNavStore;
