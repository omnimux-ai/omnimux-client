import type { JSX } from 'react'

export interface SkillCardProps {
  skill: Record<string, unknown>
  t?: (key: string, fallback?: string) => string
  onSelect?: (skill: Record<string, unknown>) => void
  active?: boolean
  categoryTitle?: string
}

export declare const ICON_FIRE: JSX.Element
export declare const CATEGORY_NAMES: Record<string, string>
export declare function CategoryIcon(props: { category?: string }): JSX.Element
export declare function SkillCard(props: SkillCardProps): JSX.Element
