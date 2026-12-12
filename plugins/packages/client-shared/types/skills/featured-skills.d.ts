export interface FeaturedSkillRecord {
  id: string
  title: string
  titleZh: string
  titleEn: string
  summary: string
  summaryZh: string
  summaryEn: string
  category?: string
  scenario?: string
  tags?: string[]
  cover?: string
  avatar?: string
  badge?: string
  skill?: string
  isHot?: boolean
  isNew?: boolean
  coverIndex?: number
  coverFile?: string
  downloads?: number
  sourceRef?: {
    repo: string
    path: string
  }
}

export interface FeaturedSkillCategory {
  id: string
  title: string
  count: number
}

export interface FeaturedSkillsSnapshot {
  schema: string
  catalogGeneratedAt: string
  source: string
  skills: FeaturedSkillRecord[]
  categories: FeaturedSkillCategory[]
}

export declare const FEATURED_SKILLS_SNAPSHOT: FeaturedSkillsSnapshot
export default FEATURED_SKILLS_SNAPSHOT
