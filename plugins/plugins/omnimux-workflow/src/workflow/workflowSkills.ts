import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUNDLED_SKILL_RANK,
  loadBundledSkills,
  registerBundledSkills,
  type BundledSkillEntry,
  type SkillContextLike,
} from '../../lib/host-kit.js';

export const WORKFLOW_VIDEO_DECONSTRUCT_SKILL = 'workflow-video-deconstruct';
export const WORKFLOW_DIRECTOR_ANALYZE_SKILL = 'workflow-director-analyze';
export const WORKFLOW_IMAGE_REVERSE_PROMPT_SKILL = 'workflow-image-reverse-prompt';

export { BUNDLED_SKILL_RANK };
export const WORKFLOW_SKILL_PROVIDER_NAME = 'omnimux-workflow';

const BUNDLED_SKILL_NAMES = [
  WORKFLOW_VIDEO_DECONSTRUCT_SKILL,
  WORKFLOW_DIRECTOR_ANALYZE_SKILL,
  WORKFLOW_IMAGE_REVERSE_PROMPT_SKILL,
] as const;

export type BundledWorkflowSkill = BundledSkillEntry;
export type WorkflowSkillContextLike = SkillContextLike;

function resolveDefaultSkillsRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    // Bundled host artifact: dist/index.js -> ../skills
    join(here, '..', 'skills'),
    // Source tree: src/workflow/workflowSkills.ts -> ../../skills
    join(here, '..', '..', 'skills'),
    // Deeper test bundle or nested module fallback
    join(here, '..', '..', '..', 'skills'),
  ];
  for (const candidate of candidates) {
    if (BUNDLED_SKILL_NAMES.some((name) => existsSync(join(candidate, name, 'SKILL.md')))) {
      return candidate;
    }
  }
  return candidates[0]!;
}

/**
 * Load bundled workflow skills from `skills/<name>/SKILL.md`.
 */
export function loadBundledWorkflowSkills(skillsRoot: string = resolveDefaultSkillsRoot()): BundledWorkflowSkill[] {
  return loadBundledSkills({ skillsRoot, names: BUNDLED_SKILL_NAMES });
}

/**
 * Register bundled workflow skills into DSH native `ctx.skills` so Hub
 * `headlessSkill` and foreground Agent chat share the exact same source of truth.
 */
export function registerWorkflowSkills(ctx: WorkflowSkillContextLike | undefined | null, skillsRoot?: string): void {
  registerBundledSkills(ctx, {
    provider: WORKFLOW_SKILL_PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    skills: loadBundledWorkflowSkills(skillsRoot),
  });
}
