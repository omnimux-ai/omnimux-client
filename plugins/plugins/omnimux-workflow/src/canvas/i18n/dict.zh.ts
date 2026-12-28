/**
 * zh dictionary assembler (flat dot-grouped keys).
 * Domain entries live under `./domains/*.ts` to reduce merge collisions.
 */
import { zh as coreZh } from './domains/core.ts';
import { zh as toolbarAndPillsZh } from './domains/toolbarAndPills.ts';
import { zh as panelAndAssetsZh } from './domains/panelAndAssets.ts';
import { zh as imageToolsZh } from './domains/imageTools.ts';
import { zh as videoToolsZh } from './domains/videoTools.ts';

const zh = {
  ...coreZh,
  ...toolbarAndPillsZh,
  ...panelAndAssetsZh,
  ...imageToolsZh,
  ...videoToolsZh,
} as const;

export type DictKey = keyof typeof zh;
export default zh;
