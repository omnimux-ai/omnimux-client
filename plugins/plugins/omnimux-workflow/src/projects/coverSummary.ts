export const MAX_COVER_ITEMS = 3;
export type CoverKind = 'empty' | 'document' | 'image' | 'audio' | 'video';
export type CoverVisualKind = 'image' | 'video';
export interface CoverMediaItem {
  kind: CoverVisualKind;
  nodeId?: string;
  mediaUrl?: string;
  thumbnailUrl?: string;
  sourceRevision?: string;
  unavailable?: boolean;
}
export interface CoverSummary {
  kind: CoverKind;
  nodeId?: string;
  mediaUrl?: string;
  thumbnailUrl?: string;
  sourceRevision?: string;
  unavailable?: boolean;
  items?: CoverMediaItem[];
}
type RecordData = Record<string, unknown>;
const record = (value: unknown): RecordData => value && typeof value === 'object' ? value as RecordData : {};
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
/** Only browser-addressable durable media. Never expose a local filesystem path. */
export function coverUrl(value: unknown): string | undefined {
  const url = text(value);
  return /^(https?:\/\/|\/omnimux-workflow\/)/i.test(url) ? url : undefined;
}
function firstUrl(...values: unknown[]): string | undefined {
  return values.map(coverUrl).find(Boolean);
}
function buildSourceRevision(nodeId: string, mediaUrl: string | undefined, thumbnailUrl: string | undefined, data: RecordData, asset?: RecordData): string {
  return JSON.stringify([nodeId, mediaUrl, thumbnailUrl, data.updatedAt, asset?.updatedAt, asset?.assetId, asset?.sizeBytes]);
}
function visualItemsOfNode(node: RecordData): CoverMediaItem[] {
  const data = record(node.data);
  const rawKind = text(data.materialType || data.mediaType || node.type);
  const mediaKind = rawKind === 'video_composition' ? 'video' : rawKind;
  if (mediaKind !== 'image' && mediaKind !== 'video') return [];
  const nodeId = text(node.id);
  const assets = Array.isArray(data.mediaAssets) ? data.mediaAssets.map(record) : [];
  const typedAssets = assets.filter((item) => text(item.type) === mediaKind && coverUrl(item.url));
  const nodeThumb = mediaKind === 'video'
    ? firstUrl(data.thumbnailUrl, data.outputThumbnailUrl, data.coverUrl)
    : undefined;
  if (typedAssets.length > 0) {
    return typedAssets.map((asset, index) => {
      const mediaUrl = coverUrl(asset.url);
      const thumbnailUrl = mediaKind === 'image'
        ? mediaUrl
        : firstUrl(index === 0 ? nodeThumb : undefined, asset.thumbnail);
      return {
        kind: mediaKind,
        nodeId,
        mediaUrl,
        thumbnailUrl,
        sourceRevision: buildSourceRevision(nodeId, mediaUrl, thumbnailUrl, data, asset),
      };
    });
  }
  const mediaUrl = firstUrl(
    data.mediaUrl,
    mediaKind === 'image' ? data.imageUrl : undefined,
    mediaKind === 'video' ? data.outputVideoUrl : undefined,
    data.outputUrl,
  );
  const thumbnailUrl = mediaKind === 'image'
    ? mediaUrl
    : firstUrl(nodeThumb, text(assets[0]?.type) === mediaKind ? assets[0]?.thumbnail : undefined);
  if (!mediaUrl && !(mediaKind === 'video' && thumbnailUrl)) return [];
  return [{
    kind: mediaKind,
    nodeId,
    mediaUrl,
    thumbnailUrl,
    sourceRevision: buildSourceRevision(nodeId, mediaUrl, thumbnailUrl, data),
  }];
}
/** order is first-observed persisted node order, independent of visual stacking. */
export function summarizeCover(nodes: unknown[], order: string[] = []): CoverSummary {
  const items = nodes.map(record);
  const rank = new Map(order.map((id, index) => [id, index]));
  const ordered = items.map((node, index) => ({ node, rank: rank.get(text(node.id)) ?? order.length + index }))
    .sort((a, b) => a.rank - b.rank);
  let document = false;
  let primary: CoverSummary | undefined;
  let firstUnavailable: CoverSummary | undefined;
  const visualItems: CoverMediaItem[] = [];
  const seenUrls = new Set<string>();

  for (const { node } of ordered) {
    const data = record(node.data);
    const kind = text(data.materialType || data.mediaType || node.type);
    if (text(data.content) || text(data.generatedContent) || (Array.isArray(data.rows) && data.rows.length)
      || (Array.isArray(record(data.document).rows) && (record(data.document).rows as unknown[]).length)) document = true;
    const mediaKind = kind === 'video_composition' ? 'video' : kind;
    if (!['image', 'audio', 'video'].includes(mediaKind)) continue;
    if (mediaKind === 'audio') {
      const assets = Array.isArray(data.mediaAssets) ? data.mediaAssets.map(record) : [];
      const asset = assets.find((item) => text(item.type) === 'audio' && coverUrl(item.url));
      const mediaUrl = firstUrl(asset?.url, data.mediaUrl, data.outputUrl);
      const thumbnailUrl = firstUrl(data.thumbnailUrl, data.outputThumbnailUrl, data.coverUrl, asset?.thumbnail);
      if (!mediaUrl) {
        if (!firstUnavailable && text(data.realPath || data.real_path)) {
          firstUnavailable = { kind: 'audio', nodeId: text(node.id), unavailable: true };
        }
        continue;
      }
      if (!primary) {
        primary = {
          kind: 'audio',
          nodeId: text(node.id),
          mediaUrl,
          thumbnailUrl,
          sourceRevision: buildSourceRevision(text(node.id), mediaUrl, thumbnailUrl, data, asset),
        };
      }
      continue;
    }
    const candidates = visualItemsOfNode(node);
    if (candidates.length === 0) {
      if (!firstUnavailable && text(data.realPath || data.real_path)) {
        firstUnavailable = { kind: mediaKind as CoverKind, nodeId: text(node.id), unavailable: true };
      }
      continue;
    }
    if (!primary) {
      primary = { ...candidates[0]! };
    }
    if (visualItems.length < MAX_COVER_ITEMS) {
      for (const candidate of candidates) {
        if (visualItems.length >= MAX_COVER_ITEMS) break;
        const dedupeKey = candidate.mediaUrl || candidate.thumbnailUrl;
        if (!dedupeKey || seenUrls.has(dedupeKey)) continue;
        seenUrls.add(dedupeKey);
        visualItems.push(candidate);
      }
    }
    if (primary && visualItems.length >= MAX_COVER_ITEMS) break;
  }

  if (primary) {
    return visualItems.length > 0 ? { ...primary, items: visualItems } : primary;
  }
  if (firstUnavailable) return firstUnavailable;
  return { kind: document ? 'document' : 'empty' };
}
export function projectCover(covers: CoverSummary[]): CoverSummary {
  const selected = covers.find((cover) => ['image', 'audio', 'video'].includes(cover.kind))
    ?? covers.find((cover) => cover.kind === 'document') ?? { kind: 'empty' as const };
  const index = covers.indexOf(selected);
  return covers.slice(0, index < 0 ? covers.length : index).some((cover) => cover.unavailable)
    ? { ...selected, unavailable: true } : selected;
}
