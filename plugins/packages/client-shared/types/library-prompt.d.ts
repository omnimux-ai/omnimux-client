export declare const LIBRARY_STAGE_PROMPT_EVENT = 'omnimux:library-stage:prompt';
export declare const COMPOSER_DRAFT_CHANGED_EVENT = 'omnimux:composer:draft-changed';

export interface LibraryPromptCardInput {
  lane?: string;
  title?: string;
  name?: string;
  [key: string]: unknown;
}

export declare function promptForCard(card: LibraryPromptCardInput | null | undefined): string;
export declare function mergeLibraryPrompt(draft: unknown, prompt: unknown): string;
export declare function removeLibraryPrompt(draft: unknown, prompt: unknown): string;
export declare function draftContainsLibraryPrompt(draft: unknown, prompt: unknown): boolean;
export declare function resolveAttachmentAutoPrompt(attachment: unknown): string;
