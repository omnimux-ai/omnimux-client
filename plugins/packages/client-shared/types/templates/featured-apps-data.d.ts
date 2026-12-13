export interface FeaturedAppCard extends Record<string, unknown> {
  appId: string;
  categoryKey: string;
  categoryNameZh: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  coverUrl: string;
  previewVideoUrl: string;
  manifest: Record<string, unknown> | null;
}

export interface FeaturedAppListItem extends FeaturedAppCard {
  id: string;
  title: string;
  description: string;
  prompt: string;
  promptZh: string;
  cover: string;
  thumbnailUrl: string;
  categorySlug: string;
  type: 'app';
  isApp: true;
}

export declare const FEATURED_APPS_CARDS: readonly FeaturedAppCard[];
export declare const FEATURED_APPS_LIST: readonly FeaturedAppListItem[];
