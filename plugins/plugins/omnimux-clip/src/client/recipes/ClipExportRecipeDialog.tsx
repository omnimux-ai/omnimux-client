import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, IconButton } from 'dsh-ui-kit'
import { X } from 'lucide-react'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openreel/ui'
import { useEditorPortalRoot } from '@openreel/ui/lib/portal-root'
import { useVisibleEditorPane } from '../hooks/useVisibleEditorPane'
import { useClipT } from '../i18n/index.js'
import { useClipEditorActions } from '../live/EditorSeat.jsx'
import { backgroundTasks } from '@openreel/core/tasks/task-registry'
import { createProjectTaskGuard } from '../openreel/web/services/project-task-guard'
import { CLIP_API_PREFIX } from '../host/projectApi.js'
import './clip-export-recipe.css'

const RECIPE_NAME_MAX_UTF16 = 40

interface RecipeSummaryRow {
  assetId: string
  name: string
  etag?: string
}

interface ExtractStats {
  segmentCount: number
  slotCount: number
  checkCount: number
  durationSec: number
  aspect: string
}

interface ExtractPreviewResponse {
  recipe?: { name?: string; summary?: string }
  stats?: ExtractStats
  warnings?: string[]
  code?: string
  error?: string
  message?: string
}

interface FlushResult {
  persisted?: boolean
  synchronized?: boolean
  conflict?: boolean
  missing?: boolean
}

function clampUtf16CodePoints(raw: string, maxUnits = RECIPE_NAME_MAX_UTF16): string {
  let out = ''
  for (const ch of raw) {
    if (out.length + ch.length > maxUnits) break
    out += ch
  }
  return out
}

async function readJsonSafe<T>(res: Response, label: string): Promise<T> {
  try {
    return (await res.json()) as T
  } catch (error) {
    console.warn(`[omnimux-clip] Failed parsing ${label} response:`, error)
    return {} as T
  }
}

function formatApiError(
  data: { code?: string; error?: string; message?: string } | null,
  t: (k: string, args?: unknown[]) => string,
) {
  const code = data?.code || data?.error || ''
  if (code === 'recipe-extract-empty') return t('Add clips to the timeline before saving a recipe.')
  if (code === 'recipe-conflict') return t('This recipe changed or duplicates an existing name. Review your choice and try again.')
  if (code === 'asset-library-unavailable') return t('Asset library service is currently unavailable.')
  return data?.message || t('Could not export recipe from timeline.')
}

export function ClipExportRecipeDialog({
  isOpen,
  onClose,
  projectId,
  defaultProjectName,
}: {
  isOpen: boolean
  onClose: () => void
  projectId: string
  defaultProjectName?: string
}) {
  const t = useClipT()
  const portal = useEditorPortalRoot()
  const pane = useVisibleEditorPane(isOpen ? portal : null)
  const { flushProject } = useClipEditorActions() as {
    flushProject?: () => Promise<FlushResult>
  }
  const tRef = useRef(t)
  tRef.current = t
  const flushRef = useRef(flushProject)
  flushRef.current = flushProject
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const [loadingPreview, setLoadingPreview] = useState(false)
  const [saving, setSaving] = useState(false)
  const [mode, setMode] = useState<'create' | 'update'>('create')
  const [existingRecipes, setExistingRecipes] = useState<RecipeSummaryRow[]>([])
  const [selectedAssetId, setSelectedAssetId] = useState('')
  const [name, setName] = useState('')
  const [summary, setSummary] = useState('')
  const [stats, setStats] = useState<ExtractStats | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [errorMsg, setErrorMsg] = useState('')
  const [savedName, setSavedName] = useState('')

  const selectedTarget = useMemo(
    () => existingRecipes.find((item) => item.assetId === selectedAssetId) ?? null,
    [existingRecipes, selectedAssetId],
  )

  const dialogStyle = pane?.clipped
    ? {
        left: pane.left + pane.width / 2,
        top: pane.top + pane.height / 2,
        width: Math.max(0, Math.min(460, pane.width - 24)),
        maxHeight: Math.max(0, pane.height - 24),
      }
    : undefined

  const refreshRecipeList = useCallback(async (signal?: AbortSignal) => {
    const res = await fetch(`${CLIP_API_PREFIX}/recipes?limit=100`, {
      credentials: 'include',
      signal,
    })
    if (!res.ok) return []
    const listJson = await readJsonSafe<{ recipes?: RecipeSummaryRow[] }>(res, 'recipes list')
    const validRows = (listJson.recipes || []).filter((item) => item.assetId && item.name && item.etag)
    setExistingRecipes(validRows)
    setSelectedAssetId((prev) => (prev && validRows.some((r) => r.assetId === prev) ? prev : validRows[0]?.assetId || ''))
    return validRows
  }, [])

  const syncProjectToHost = useCallback(async (): Promise<string | null> => {
    const flush = flushRef.current
    if (typeof flush !== 'function') return null
    let result: FlushResult
    try {
      result = await flush()
    } catch (error) {
      console.warn('[omnimux-clip] Failed syncing project before recipe export:', error)
      return tRef.current('Save your timeline changes before exporting a recipe.')
    }
    if (result?.conflict) {
      return tRef.current('Resolve the project save conflict before saving a recipe.')
    }
    if (result && !result.missing && result.synchronized === false) {
      return tRef.current('Save your timeline changes before exporting a recipe.')
    }
    return null
  }, [])

  useEffect(() => {
    if (!isOpen || !projectId) return undefined
    const controller = new AbortController()
    setLoadingPreview(true)
    setSaving(false)
    setErrorMsg('')
    setSavedName('')
    setWarnings([])
    setStats(null)
    setMode('create')
    setName(clampUtf16CodePoints(defaultProjectName || ''))
    setSummary('')

    void (async () => {
      try {
        const syncError = await syncProjectToHost()
        if (controller.signal.aborted) return
        if (syncError) {
          setErrorMsg(syncError)
          return
        }

        const [previewRes] = await Promise.all([
          fetch(`${CLIP_API_PREFIX}/projects/${encodeURIComponent(projectId)}/export-recipe`, {
            method: 'POST',
            credentials: 'include',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dryRun: true }),
          }),
          refreshRecipeList(controller.signal).catch((error) => {
            if (!controller.signal.aborted) {
              console.warn('[omnimux-clip] Failed loading existing recipes list:', error)
            }
            return []
          }),
        ])

        if (controller.signal.aborted) return
        const previewJson = await readJsonSafe<ExtractPreviewResponse>(previewRes, 'export recipe preview')
        if (!previewRes.ok) {
          setErrorMsg(formatApiError(previewJson, tRef.current))
          return
        }
        if (previewJson.stats) setStats(previewJson.stats)
        if (Array.isArray(previewJson.warnings)) setWarnings(previewJson.warnings)
        setName(clampUtf16CodePoints(String(previewJson.recipe?.name || defaultProjectName || '')))
        setSummary(String(previewJson.recipe?.summary || ''))
      } catch (error) {
        if (!controller.signal.aborted) {
          console.warn('[omnimux-clip] Export recipe preview failed:', error)
          setErrorMsg(tRef.current('Could not export recipe from timeline.'))
        }
      } finally {
        if (!controller.signal.aborted) setLoadingPreview(false)
      }
    })()

    return () => {
      controller.abort()
    }
  }, [isOpen, projectId, defaultProjectName, refreshRecipeList, syncProjectToHost])

  const effectiveName = mode === 'update' && selectedTarget ? selectedTarget.name : name.trim()
  const canSubmit = !loadingPreview && !saving && Boolean(stats) && effectiveName.length > 0 && (mode === 'create' || Boolean(selectedTarget?.etag))

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSubmit) return
    const guard = createProjectTaskGuard()
    setSaving(true)
    setErrorMsg('')
    try {
      await backgroundTasks.track(
        {
          id: `export-recipe:${guard.projectId}:${Date.now()}`,
          kind: 'other',
          source: 'recipes',
          title: t('Save timeline as recipe'),
        },
        async (ctx) => {
          const combined = AbortSignal.any([guard.signal, ctx.signal])
          const syncError = await syncProjectToHost()
          guard.assertSameProject()
          if (syncError) {
            if (mountedRef.current && guard.isSameProject()) setErrorMsg(syncError)
            return
          }
          const payload: Record<string, unknown> = {
            name: effectiveName,
            summary: summary.trim() || undefined,
          }
          if (mode === 'update' && selectedTarget) {
            payload.assetId = selectedTarget.assetId
            payload.expectedEtag = selectedTarget.etag
          }
          const res = await fetch(`${CLIP_API_PREFIX}/projects/${encodeURIComponent(projectId)}/export-recipe`, {
            method: 'POST',
            credentials: 'include',
            signal: combined,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          guard.assertSameProject()
          const json = await readJsonSafe<{ name?: string; code?: string; error?: string; message?: string }>(res, 'export recipe save')
          if (!res.ok) {
            if (res.status === 409) {
              await refreshRecipeList(combined).catch((err) => {
                if (!combined.aborted) {
                  console.warn('[omnimux-clip] Failed refreshing recipes after conflict:', err)
                }
              })
            }
            if (mountedRef.current && guard.isSameProject()) {
              setErrorMsg(formatApiError(json, t))
            }
            return
          }
          if (mountedRef.current && guard.isSameProject()) {
            setSavedName(json.name || effectiveName)
          }
        },
      )
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      console.warn('[omnimux-clip] Saving exported recipe failed:', error)
      if (mountedRef.current && guard.isSameProject()) {
        setErrorMsg(t('Could not export recipe from timeline.'))
      }
    } finally {
      guard.dispose()
      if (mountedRef.current) setSaving(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        hideCloseButton
        aria-describedby={undefined}
        className="clip-export-recipe-dialog absolute flex max-w-none flex-col gap-0 overflow-hidden p-0"
        style={dialogStyle}
        data-testid="clip-export-recipe-dialog"
      >
        <div className="clip-export-recipe-header">
          <div className="clip-export-recipe-header-text">
            <DialogTitle className="clip-export-recipe-title">{t('Save timeline as recipe')}</DialogTitle>
          </div>
          <DialogClose asChild>
            <IconButton aria-label={t('Close')} size="sm">
              <X size={16} aria-hidden="true" />
            </IconButton>
          </DialogClose>
        </div>

        <div className="clip-export-recipe-body">
          {loadingPreview ? (
            <div className="clip-export-recipe-loading" role="status">{t('Extracting timeline structure...')}</div>
          ) : savedName ? (
            <>
              <div className="clip-export-recipe-saved" data-testid="export-recipe-saved">
                {t('Recipe saved as "{0}". You can reference it with @ in chat.', [savedName])}
              </div>
              <div className="clip-export-recipe-footer">
                <Button type="button" variant="primary" size="sm" onClick={onClose}>{t('Done')}</Button>
              </div>
            </>
          ) : (
            <form onSubmit={handleSave} className="clip-export-recipe-field">
              {stats && (
                <div className="clip-export-recipe-stats" data-testid="export-recipe-stats">
                  <span>{stats.aspect}</span>
                  <span>{stats.durationSec}s</span>
                  <span>{t('Segments')} {stats.segmentCount}</span>
                  <span>{t('Slots')} {stats.slotCount}</span>
                </div>
              )}

              {existingRecipes.length > 0 && (
                <div className="clip-export-recipe-field">
                  <span className="clip-export-recipe-label">{t('Save mode')}</span>
                  <div className="clip-export-recipe-mode-group" role="group" aria-label={t('Save mode')}>
                    <Button
                      type="button"
                      size="sm"
                      variant={mode === 'create' ? 'primary' : 'outline'}
                      aria-pressed={mode === 'create'}
                      onClick={() => setMode('create')}
                    >
                      {t('Create new recipe')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={mode === 'update' ? 'primary' : 'outline'}
                      aria-pressed={mode === 'update'}
                      onClick={() => setMode('update')}
                    >
                      {t('Update existing recipe')}
                    </Button>
                  </div>
                </div>
              )}

              {mode === 'update' && existingRecipes.length > 0 && (
                <div className="clip-export-recipe-field">
                  <Label htmlFor="export-recipe-target" className="clip-export-recipe-label">{t('Target recipe')}</Label>
                  <Select value={selectedAssetId} onValueChange={setSelectedAssetId}>
                    <SelectTrigger
                      id="export-recipe-target"
                      aria-label={t('Target recipe')}
                      className="clip-export-recipe-select"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="clip-export-recipe-select-content">
                      {existingRecipes.map((item) => (
                        <SelectItem key={item.assetId} value={item.assetId}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="clip-export-recipe-field">
                <Label htmlFor="export-recipe-name" className="clip-export-recipe-label">{t('Replication recipe name')}</Label>
                <Input
                  id="export-recipe-name"
                  className="clip-export-recipe-input"
                  value={effectiveName}
                  maxLength={RECIPE_NAME_MAX_UTF16}
                  disabled={mode === 'update'}
                  onChange={(e) => setName(clampUtf16CodePoints(e.target.value))}
                />
              </div>

              <div className="clip-export-recipe-field">
                <Label htmlFor="export-recipe-summary" className="clip-export-recipe-label">{t('Summary')}</Label>
                <textarea
                  id="export-recipe-summary"
                  rows={2}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  className="clip-export-recipe-textarea"
                />
              </div>

              {warnings.length > 0 && (
                <div className="clip-export-recipe-warnings" data-testid="export-recipe-warnings">
                  {warnings.map((w, idx) => (
                    <div key={idx}>{w}</div>
                  ))}
                </div>
              )}

              {errorMsg && (
                <p role="alert" className="clip-export-recipe-error" data-testid="export-recipe-error">
                  {errorMsg}
                </p>
              )}

              <div className="clip-export-recipe-footer">
                <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t('Cancel')}</Button>
                <Button type="submit" variant="primary" size="sm" disabled={!canSubmit}>
                  {saving ? t('Saving...') : t('Save replication recipe')}
                </Button>
              </div>
            </form>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
