import type { ComponentType } from 'react'

export interface TrendingVideoCardProps {
  item: Record<string, unknown>
  t: (key: string, fallback?: string) => string
  onRecreate: (item: Record<string, unknown>) => void
  active?: boolean
}

export declare const TrendingVideoCard: ComponentType<TrendingVideoCardProps>
