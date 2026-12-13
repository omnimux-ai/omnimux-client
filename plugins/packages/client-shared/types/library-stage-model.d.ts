export declare const LIBRARY_STAGE_EVENT: 'omnimux:library-stage';
export declare const LIBRARY_STAGE_DOCK_ID: 'omnimux-library-stage';
export {
  COMPOSER_DRAFT_CHANGED_EVENT,
  LIBRARY_STAGE_PROMPT_EVENT,
  draftContainsLibraryPrompt,
  mergeLibraryPrompt,
  promptForCard,
  removeLibraryPrompt,
} from './library-prompt.js';
export {
  publishActiveSkill,
  readActiveSkill,
  requestSkillAttach,
  subscribeSkillChanged,
} from './skill-event.js';
export type LibraryLaneItems = Array<Record<string, unknown>> & {
  items: Array<Record<string, unknown>>;
  total?: number;
  hasMore: boolean;
};

export interface LibraryCardsResult {
  cards: Array<Record<string, unknown>>;
  errors: Record<string, { message: string; code: string }>;
  lanes: string[];
  hasMore: boolean;
  page: number;
  total?: number;
}

export declare const LIBRARY_TABS: readonly { id: string; label: string }[];
export declare function tabForKind(kind: string): string;
export declare function sourcesForTab(tab: string): string[];
export declare function loadInspiration(
  fetchImpl?: typeof fetch,
  limit?: number,
  deps?: Record<string, unknown>,
): Promise<LibraryLaneItems>;
export declare function loadTrending(
  fetchImpl?: typeof fetch,
  limit?: number,
  deps?: Record<string, unknown>,
): Promise<LibraryLaneItems>;
export declare function loadLibraryCards(
  tab: string,
  deps?: Record<string, unknown>,
): Promise<LibraryCardsResult>;
