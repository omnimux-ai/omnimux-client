/**
 * en dictionary assembler matching `DictKey` from `./dict.zh.ts`.
 * Domain entries live under `./domains/*.ts` to reduce merge collisions.
 */
import type { DictKey } from './dict.zh.ts';
import { en as coreEn } from './domains/core.ts';
import { en as toolbarAndPillsEn } from './domains/toolbarAndPills.ts';
import { en as panelAndAssetsEn } from './domains/panelAndAssets.ts';
import { en as imageToolsEn } from './domains/imageTools.ts';
import { en as videoToolsEn } from './domains/videoTools.ts';

const en: Record<DictKey, string> = {
  ...coreEn,
  ...toolbarAndPillsEn,
  ...panelAndAssetsEn,
  ...imageToolsEn,
  ...videoToolsEn,
};

export default en;
