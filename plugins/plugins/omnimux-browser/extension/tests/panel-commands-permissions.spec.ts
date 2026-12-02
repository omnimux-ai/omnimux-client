// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  localSlashEntries,
  parseCommandDirectory,
  parseSkillDirectory,
  rankSlashEntries,
  resolveComposerLine,
  slashEntries,
  slashQuery,
} from '../src/panel/commands.ts'
import { PermissionPresetIcon } from '../src/panel/components/icons.tsx'
import {
  isExperimentalPreset,
  isSelectablePreset,
  parseSessionPermissions,
  permissionLabel,
  requiresRiskConfirmation,
} from '../src/panel/permissions.ts'
import { transferredImageFiles } from '../src/panel/attachments.ts'
import { PANEL_COPY } from '../src/panel/strings.ts'

describe('panel slash commands, skills, permissions, and image paste/drop helpers', () => {
  it('parses slash query tokens and ranks prefix hits ahead of subsequences', () => {
    expect(slashQuery('/mod', 4)).toBe('mod')
    expect(slashQuery('/clear args', 11)).toBeNull()
    expect(slashQuery(' /clear', 7)).toBeNull()

    const commands = parseCommandDirectory({
      commands: [
        { name: 'compact', description: 'Compact context' },
        { name: 'clear', description: 'Clear thread' },
      ],
      provisional: false,
    })
    const skills = parseSkillDirectory({
      skills: [
        { name: 'clear', description: 'Skill shadowed by command', modelInvocable: true },
        { name: 'model-audit', description: 'Inspect model usage', modelInvocable: false },
      ],
      provisional: false,
    })
    expect(commands?.commands).toHaveLength(2)
    expect(skills?.skills).toHaveLength(2)

    const entries = slashEntries(commands!.commands, skills!.skills, localSlashEntries(PANEL_COPY.en))
    // Host command `clear` shadows skill `clear` cleanly.
    expect(entries.filter((entry) => entry.name === 'clear')).toHaveLength(1)
    expect(entries.find((entry) => entry.name === 'model-audit')?.userOnly).toBe(true)

    const ranked = rankSlashEntries(entries, 'cl')
    expect(ranked[0]?.name).toBe('clear')
  })

  it('arbitrates local /model, host commands, skills, unknown commands, and leading-space escapes', () => {
    const catalogs = {
      commands: [{ name: 'compact', description: 'Compact' }],
      skills: [{ name: 'ui-review', description: 'UI review', modelInvocable: true }],
      local: localSlashEntries(PANEL_COPY.en),
    }

    expect(resolveComposerLine('/model', catalogs)).toEqual({ kind: 'local', name: 'model' })
    expect(resolveComposerLine('/compact 10', catalogs)).toEqual({ kind: 'command', name: 'compact', line: '/compact 10' })
    expect(resolveComposerLine('/ui-review check header', catalogs)).toEqual({ kind: 'skill', name: 'ui-review' })
    expect(resolveComposerLine('/unknown-cmd', catalogs)).toEqual({ kind: 'unknown-command', name: 'unknown-cmd' })
    expect(resolveComposerLine(' /usr/local/bin', catalogs)).toEqual({ kind: 'prompt' })
  })

  it('parses session permissions, prevents selecting custom, and flags risky presets', () => {
    const dir = parseSessionPermissions({
      current: 'workspace-write',
      defaultPreset: 'workspace-write',
      routable: true,
      provisional: false,
      options: [
        { value: 'read-only', name: 'Read only' },
        { value: 'workspace-write', name: 'Workspace' },
        { value: 'danger-full-access', name: 'Full' },
        { value: 'auto', name: 'Auto review' },
      ],
    })
    expect(dir?.routable).toBe(true)
    expect(isSelectablePreset('custom')).toBe(false)
    expect(isSelectablePreset('workspace-write')).toBe(true)
    expect(requiresRiskConfirmation('danger-full-access')).toBe(true)
    expect(requiresRiskConfirmation('auto')).toBe(true)
    expect(requiresRiskConfirmation('read-only')).toBe(false)
    expect(isExperimentalPreset('auto')).toBe(true)
    expect(permissionLabel('read-only', undefined, PANEL_COPY.zh)).toBe(PANEL_COPY.zh.app.permissionReadOnly)
  })

  it('extracts image files from paste/drop DataTransfer payloads', () => {
    const png = new File(['abc'], 'shot.png', { type: 'image/png' })
    const txt = new File(['abc'], 'notes.txt', { type: 'text/plain' })
    const dt = {
      items: [
        { kind: 'file', type: 'text/plain', getAsFile: () => txt },
        { kind: 'file', type: 'image/png', getAsFile: () => png },
      ],
      files: [txt, png],
    } as unknown as DataTransfer

    expect(transferredImageFiles(dt)).toEqual([png])
    expect(transferredImageFiles(null)).toEqual([])
  })

  it('renders distinct shield icons per permission mode and prevents dark-theme disabled bleed', () => {
    const presets = ['read-only', 'workspace-write', 'danger-full-access', 'auto', 'custom'] as const
    const rendered = presets.map((preset) => renderToStaticMarkup(PermissionPresetIcon({ preset, size: 17 })))
    for (const markup of rendered) {
      expect(markup).toContain('<svg')
      expect(markup).toContain('width="17"')
    }
    expect(new Set(rendered).size).toBe(presets.length)

    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')
    expect(styles).toContain('.composer-actions button:not(.amp-panel button):not(.composer-chip button):disabled')
    expect(styles).not.toMatch(/^\.composer-actions button:disabled\s*\{/m)
    expect(PANEL_COPY.zh.app.slashProvisional).not.toContain('·')
    expect(PANEL_COPY.en.app.slashProvisional).not.toContain('·')
  })

  it('surfaces Host skills in slash entries while host commands remain empty before first prompt', () => {
    const entries = slashEntries(
      [],
      [{ name: 'ui-review', description: 'UI review', modelInvocable: true }],
      localSlashEntries(PANEL_COPY.zh),
    )
    expect(entries.map((entry) => entry.name)).toEqual(['ui-review', 'model'])
    expect(resolveComposerLine('/ui-review check header', {
      commands: [],
      skills: [{ name: 'ui-review', description: 'UI review', modelInvocable: true }],
      local: localSlashEntries(PANEL_COPY.zh),
    })).toEqual({ kind: 'skill', name: 'ui-review' })
  })
})
