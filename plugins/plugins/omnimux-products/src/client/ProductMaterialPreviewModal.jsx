import { useEffect, useState } from 'react'
import { Button, EmptyState, ModalDialog } from 'dsh-ui-kit'
import { bucketOf, extOf, inferMediaKind } from '../media-types.js'
import {
  assetLibraryPreviewUrl,
  listAssetLibraryFiles,
  listProductMediaFiles,
  mediaPreviewUrl,
  readAssetLibraryText,
  readProductMediaText,
} from './api.js'
import { AudioIcon, BackIcon, FileIcon, FolderIcon, TextFileIcon, VideoIcon } from './icons.jsx'

function formatSize(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function EntryIcon({ kind }) {
  if (kind === 'directory') return <FolderIcon size={16} />
  if (kind === 'video') return <VideoIcon size={16} />
  if (kind === 'audio') return <AudioIcon size={16} />
  if (kind === 'text') return <TextFileIcon size={16} />
  return <FileIcon size={16} />
}

/**
 * Read-only modal preview for non-image product materials (folders, video,
 * audio, and UTF-8 text) across both local managed copies and live Asset Library links.
 */
export function ProductMaterialPreviewModal(props) {
  const { open, t, file, productId = '', onClose } = props
  const [subPath, setSubPath] = useState('')
  const [activeChild, setActiveChild] = useState(null)
  const [entries, setEntries] = useState([])
  const [textContent, setTextContent] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const baseKind = inferMediaKind(file)
  const isAssetRef = file?.source === 'asset-ref' && Boolean(file?.asset_ref?.asset_id)
  const useDirectAsset = isAssetRef && (!productId || !file?.id)

  useEffect(() => {
    setSubPath('')
    setActiveChild(null)
    setEntries([])
    setTextContent('')
    setError('')
  }, [file?.id, file?.real_path, file?.asset_ref?.asset_id, file?.asset_ref?.file_id, file?.asset_ref?.sub_path])

  const effectiveKind = activeChild ? activeChild.kind : baseKind
  const effectiveSub = activeChild
    ? activeChild.relative_path
    : subPath
  const effectiveTitle = activeChild
    ? activeChild.name
    : (file?.original_name || file?.asset_ref?.asset_name || '')

  // Load folder entries when viewing a directory without an active child file.
  useEffect(() => {
    if (!open || !file || activeChild || baseKind !== 'directory') return undefined
    let cancelled = false
    setLoading(true)
    setError('')
    const load = async () => {
      if (useDirectAsset) {
        const ref = file.asset_ref
        const fileId = ref.file_id || ref.resolved_file_id
        if (!fileId) return { ok: false, body: { message: t('previewModal.folderLoadFailed') } }
        const combined = [ref.sub_path, subPath].filter(Boolean).join('/')
        return listAssetLibraryFiles(ref.asset_id, fileId, combined)
      }
      if (!file.id) return { ok: false, body: { message: t('previewModal.folderLoadFailed') } }
      return listProductMediaFiles({ productId, mediaId: file.id, subPath })
    }
    void load()
      .then((res) => {
        if (cancelled) return
        if (res?.ok && Array.isArray(res.body?.entries)) {
          setEntries(res.body.entries)
        } else {
          setEntries([])
          setError(res?.body?.message || res?.body?.error || t('previewModal.folderLoadFailed'))
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setEntries([])
          setError(err instanceof Error ? err.message : t('previewModal.folderLoadFailed'))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [open, file, productId, subPath, activeChild, baseKind, useDirectAsset, t])

  // Load UTF-8 text when viewing a text file.
  useEffect(() => {
    if (!open || !file || effectiveKind !== 'text') return undefined
    let cancelled = false
    setLoading(true)
    setError('')
    setTextContent('')
    const load = async () => {
      if (useDirectAsset) {
        const ref = file.asset_ref
        const fileId = ref.file_id || ref.resolved_file_id
        if (!fileId) return { ok: false, body: { message: t('previewModal.textLoadFailed') } }
        const combined = [ref.sub_path, effectiveSub].filter(Boolean).join('/')
        return readAssetLibraryText(ref.asset_id, fileId, combined)
      }
      if (!file.id) return { ok: false, body: { message: t('previewModal.textLoadFailed') } }
      return readProductMediaText({ productId, mediaId: file.id, subPath: effectiveSub })
    }
    void load()
      .then((res) => {
        if (cancelled) return
        if (res?.ok) setTextContent(res.text)
        else setError(res?.body?.message || res?.body?.error || t('previewModal.textLoadFailed'))
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : t('previewModal.textLoadFailed'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [open, file, productId, effectiveKind, effectiveSub, useDirectAsset, t])

  if (!open || !file) return null

  const streamUrl = (() => {
    if (effectiveKind !== 'image' && effectiveKind !== 'video' && effectiveKind !== 'audio') return ''
    if (useDirectAsset) {
      const ref = file.asset_ref
      const fileId = ref.file_id || ref.resolved_file_id
      if (!fileId) return ''
      const combined = [ref.sub_path, effectiveSub].filter(Boolean).join('/')
      return assetLibraryPreviewUrl(ref.asset_id, fileId, combined)
    }
    if (!file.id) return ''
    return mediaPreviewUrl({ productId, mediaId: file.id, subPath: effectiveSub, file })
  })()

  const canGoBack = Boolean(activeChild) || Boolean(subPath)
  const handleBack = () => {
    if (activeChild) {
      setActiveChild(null)
      return
    }
    const parts = subPath.split('/').filter(Boolean)
    setSubPath(parts.slice(0, -1).join('/'))
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={effectiveTitle || t('media.previewItem')}
      closeLabel={t('previewModal.close')}
      size="lg"
      className="omnimux-products-material-preview-modal"
      footer={(
        <Button variant="outline" size="sm" onClick={onClose}>
          {t('previewModal.close')}
        </Button>
      )}
    >
      <div className="omnimux-products-material-preview-body">
        {canGoBack ? (
          <div className="omnimux-products-asset-picker-crumb">
            <Button variant="ghost" size="xs" leadingIcon={<BackIcon size={12} />} onClick={handleBack}>
              {t('previewModal.back')}
            </Button>
            {effectiveSub ? (
              <span className="omnimux-products-asset-picker-crumb-text" title={effectiveSub}>
                {effectiveSub}
              </span>
            ) : null}
          </div>
        ) : null}

        {loading ? <p className="omnimux-products-asset-picker-status">{t('previewModal.loading')}</p> : null}
        {error ? <p className="omnimux-products-asset-picker-error">{error}</p> : null}

        {!loading && !error && effectiveKind === 'directory' ? (
          entries.length === 0 ? (
            <EmptyState compact title={t('previewModal.emptyFolder')} />
          ) : (
            <div className="omnimux-products-asset-picker-list">
              {entries.map((entry) => {
                const isDir = Boolean(entry.is_dir)
                const kind = isDir ? 'directory' : (entry.kind || bucketOf(extOf(entry.name)))
                const rel = entry.relative_path || [subPath, entry.name].filter(Boolean).join('/')
                const canOpen = isDir || kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'text'
                return (
                  <div
                    key={rel}
                    className={`omnimux-products-asset-picker-row${canOpen ? '' : ' is-static'}`}
                    role={canOpen ? 'button' : undefined}
                    tabIndex={canOpen ? 0 : undefined}
                    onClick={() => {
                      if (!canOpen) return
                      if (isDir) setSubPath(rel)
                      else setActiveChild({ ...entry, kind, relative_path: rel })
                    }}
                    onKeyDown={(e) => {
                      if (!canOpen) return
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        if (isDir) setSubPath(rel)
                        else setActiveChild({ ...entry, kind, relative_path: rel })
                      }
                    }}
                  >
                    <span className="omnimux-products-media-kind-static" aria-hidden="true">
                      <EntryIcon kind={kind} />
                    </span>
                    <div className="omnimux-products-asset-picker-info">
                      <span className="omnimux-products-asset-picker-name" title={entry.name}>{entry.name}</span>
                      <span className="omnimux-products-asset-picker-meta">
                        {isDir ? t('media.kindFolder') : formatSize(entry.size)}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        ) : null}

        {!loading && !error && effectiveKind === 'text' ? (
          <pre className="omnimux-products-material-text-pre">{textContent}</pre>
        ) : null}

        {!loading && !error && effectiveKind === 'image' && streamUrl ? (
          <img className="omnimux-products-material-media-el" src={streamUrl} alt={effectiveTitle} />
        ) : null}

        {!loading && !error && effectiveKind === 'video' && streamUrl ? (
          <video className="omnimux-products-material-media-el" src={streamUrl} controls playsInline />
        ) : null}

        {!loading && !error && effectiveKind === 'audio' && streamUrl ? (
          <audio className="omnimux-products-material-audio-el" src={streamUrl} controls />
        ) : null}
      </div>
    </ModalDialog>
  )
}
