import { MAX_LAYER_SEPARATION_BOXES, normalizeLayerBox, type LayerSeparationBox } from '../../shared/imageTools/layerSeparationContract.ts';
import { LayerSeparationError } from './errors.ts';

export interface LayerSeparationRoutingInput {
  strategy?: 'auto' | 'stability_first' | 'cost_first';
  channelGroupId?: string;
  allowedGroups?: string[];
}

export interface LayerSeparationRequest {
  nodeId?: string;
  imagePath: string;
  model: string;
  resolution?: string;
  prompt?: string;
  boxes?: LayerSeparationBox[];
  routing?: LayerSeparationRoutingInput | Record<string, unknown>;
  title?: string;
}

export interface ParsedLayerSeparationRequest {
  nodeId?: string;
  imagePath: string;
  model: string;
  resolution?: string;
  prompt?: string;
  boxes: LayerSeparationBox[];
  routing?: LayerSeparationRoutingInput;
  title?: string;
}

export interface LayerSeparationResultItem {
  index: number;
  ok: boolean;
  mediaUrl?: string;
  relativePath?: string;
  sha256?: string;
  assetId?: string;
  mimeType?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  error?: string;
}

export interface LayerSeparationResponse {
  ok: boolean;
  code: number;
  data?: {
    taskId?: string | null;
    layers: LayerSeparationResultItem[];
  };
  error?: string;
  message: string;
}

const VALID_ROUTING_STRATEGIES = new Set(['auto', 'stability_first', 'cost_first']);
const MAX_ALLOWED_GROUPS = 16;

function parseRoutingInput(raw: unknown): LayerSeparationRoutingInput | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: LayerSeparationRoutingInput = {};
  if (typeof src.strategy === 'string') {
    const strategy = src.strategy.trim();
    if (VALID_ROUTING_STRATEGIES.has(strategy)) {
      out.strategy = strategy as LayerSeparationRoutingInput['strategy'];
    }
  }
  if (typeof src.channelGroupId === 'string' && src.channelGroupId.trim()) {
    out.channelGroupId = src.channelGroupId.trim().slice(0, 128);
  }
  if (Array.isArray(src.allowedGroups)) {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of src.allowedGroups) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim().slice(0, 128);
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      deduped.push(trimmed);
      if (deduped.length >= MAX_ALLOWED_GROUPS) break;
    }
    if (deduped.length > 0) {
      out.allowedGroups = deduped;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseLayerSeparationRequest(raw: unknown): ParsedLayerSeparationRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new LayerSeparationError('invalid-request', '图层分离请求体无效', 400);
  }
  const body = raw as Record<string, unknown>;
  const imagePath = typeof body.imagePath === 'string' ? body.imagePath.trim() : '';
  if (!imagePath) {
    throw new LayerSeparationError('invalid-request', '缺少源图片路径', 400);
  }
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model) {
    throw new LayerSeparationError('invalid-request', '缺少图层分离模型标识', 400);
  }
  const resolution = typeof body.resolution === 'string' && body.resolution.trim()
    ? body.resolution.trim().toUpperCase()
    : undefined;
  const prompt = typeof body.prompt === 'string' && body.prompt.trim()
    ? body.prompt.trim().slice(0, 2000)
    : undefined;
  const title = typeof body.title === 'string' && body.title.trim()
    ? body.title.trim().slice(0, 160)
    : undefined;
  const nodeId = typeof body.nodeId === 'string' && body.nodeId.trim()
    ? body.nodeId.trim().slice(0, 128)
    : undefined;
  const routing = parseRoutingInput(body.routing);

  const boxes: LayerSeparationBox[] = [];
  if (Array.isArray(body.boxes)) {
    if (body.boxes.length > MAX_LAYER_SEPARATION_BOXES) {
      throw new LayerSeparationError('invalid-request', `最多支持框选 ${MAX_LAYER_SEPARATION_BOXES} 个区域`, 400);
    }
    for (let i = 0; i < body.boxes.length; i += 1) {
      const item = body.boxes[i];
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const normalized = normalizeLayerBox({
        x: Number(rec.x),
        y: Number(rec.y),
        width: Number(rec.width),
        height: Number(rec.height),
      });
      if (!normalized) continue;
      boxes.push({
        id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 64) : `box_${i + 1}`,
        ...normalized,
      });
    }
  }

  return {
    ...(nodeId ? { nodeId } : {}),
    imagePath,
    model,
    ...(resolution ? { resolution } : {}),
    ...(prompt ? { prompt } : {}),
    boxes,
    ...(routing ? { routing } : {}),
    ...(title ? { title } : {}),
  };
}
