import type { CreativePresetItem } from './catalog.js';

export interface CompileCreativePromptOptions {
  format?: CreativePresetItem | null;
  hook?: CreativePresetItem | null;
  style?: CreativePresetItem | null;
  userQuery?: string;
  language?: 'zh-CN' | 'en-US' | string;
}

export declare function compileCreativePrompt(options?: CompileCreativePromptOptions): string;
