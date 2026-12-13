export interface AuroraPreset {
  accent: string
  bg: string
  glow: string
}

export declare const AURORA_PRESETS: AuroraPreset[]
export declare function hashSeed(str: string): number
export declare function resolveSkillAuroraStyle(item: Record<string, unknown> | null | undefined): AuroraPreset
