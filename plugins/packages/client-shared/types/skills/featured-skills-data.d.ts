export type SkillTranslateFn = (key: string, fallback?: string) => string

export declare function isLocaleEn(t?: SkillTranslateFn): boolean
export declare function resolveSkillTitle(skill: Record<string, unknown> | null | undefined, t?: SkillTranslateFn): string
export declare function resolveSkillSummary(skill: Record<string, unknown> | null | undefined, t?: SkillTranslateFn): string
export declare function filterSkillsByCategory<T extends Record<string, unknown>>(
  skills: readonly T[] | null | undefined,
  categoryId?: string,
): T[]
export declare function buildSkillPrompt(skill: Record<string, unknown> | null | undefined, t?: SkillTranslateFn): string
