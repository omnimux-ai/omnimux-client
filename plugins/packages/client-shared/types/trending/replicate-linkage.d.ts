export declare const REPLICATE_SOURCE_PLUGIN: 'omnimux-inspiration'
export declare const REPLICATE_FALLBACK_TITLE: string
export declare const SKILL_CHANGED_EVENT: 'omnimux:skill:changed'
export declare const REPLICATE_CLEARED_EVENT: 'omnimux:replicate:cleared'
export declare const RECREATE_SKILL: Readonly<{
  id: string
  name: string
  title: string
  slug: string
  description: string
}>
export declare const RECREATE_PROMPT: string

export declare function isRecreateSkill(skill: Record<string, unknown> | null | undefined): boolean
export declare function shouldReleaseReplicateAttachments(
  skill: Record<string, unknown> | null | undefined,
  activeSkill?: Record<string, unknown> | null | undefined,
): boolean
export declare function buildReplicateAttachmentPayload(
  item: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null
export declare function readReplicateEntityId(attachment: Record<string, unknown> | null | undefined): string
export declare function findReplicateAttachment(
  attachments: readonly Record<string, unknown>[] | null | undefined,
): Record<string, unknown> | null
