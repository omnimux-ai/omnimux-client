export interface InspirationCardRow {
  id: string;
  title: string;
  name: string;
  previewUrl: string;
  kind: 'video' | 'image';
  is_local: boolean;
  category: string;
  platform: string;
  source: Record<string, unknown>;
}

export declare function hostMediaSrc(url: unknown): string;
export declare function pickCoverSrc(row: unknown): string;
export declare function pickVideoSrc(row: unknown): string;
export declare function mapInspirationRow(row: unknown, isLocal?: boolean): InspirationCardRow | null;
