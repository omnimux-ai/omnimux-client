/**
 * Registers dedicated C-class ConfigPanelShell editors for image-derived
 * output cards (`image_hd_upscale`, `image_remove_background`, `video_lip_sync`).
 */

import { IMAGE_CUTOUT_ORIGIN } from '../../../../../../shared/imageTools/planImageCutoutDownstream.ts';
import { IMAGE_HD_UPSCALE_ORIGIN } from '../../../../../../shared/imageTools/planImageUpscaleDownstream.ts';
import { LIP_SYNC_ORIGIN } from '../../../../utils/planLipSyncDownstream.ts';
import { registerOriginConfigPanel } from '../originPanelRegistry';
import { ImageCutoutConfigPanel } from './ImageCutoutConfigPanel';
import { ImageUpscaleConfigPanel } from './ImageUpscaleConfigPanel';
import { LipSyncConfigPanel } from './LipSyncConfigPanel';

registerOriginConfigPanel({
  origin: IMAGE_HD_UPSCALE_ORIGIN,
  panelWidth: 420,
  component: ImageUpscaleConfigPanel,
});

registerOriginConfigPanel({
  origin: IMAGE_CUTOUT_ORIGIN,
  panelWidth: 420,
  component: ImageCutoutConfigPanel,
});

registerOriginConfigPanel({
  origin: LIP_SYNC_ORIGIN,
  panelWidth: 480,
  component: LipSyncConfigPanel,
});
