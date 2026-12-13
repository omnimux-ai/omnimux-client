export declare const SKILL_CHANGED_EVENT = 'omnimux:skill:changed';

export type ActiveSkillOrigin = 'slash' | 'custom' | 'shortcut';

export interface ActiveSkillIdentity {
  id?: string;
  name?: string;
  title?: string;
  slug?: string;
  description?: string;
  summary?: string;
  category?: string;
  categories?: readonly string[];
  origin?: ActiveSkillOrigin;
  [key: string]: unknown;
}

export declare function readActiveSkill(win?: Window | null): ActiveSkillIdentity | null;
export declare function publishActiveSkill(skill: ActiveSkillIdentity | null, win?: Window | null): ActiveSkillIdentity | null;
export declare function requestSkillAttach(skill: ActiveSkillIdentity | null, win?: Window | null): void;
export declare function dispatchSkillChanged(skill: ActiveSkillIdentity | null, win?: Window | null): void;
export declare function subscribeSkillChanged(listener: (skill: ActiveSkillIdentity | null) => void, win?: Window | null): () => void;
export declare function resolveSkillFromEvent(event: unknown): ActiveSkillIdentity | null;
