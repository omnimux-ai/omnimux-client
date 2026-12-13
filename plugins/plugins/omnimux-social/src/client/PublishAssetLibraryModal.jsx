import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, ModalDialog } from 'dsh-ui-kit'
import { MediaPickerDialogBase } from 'dsh-ui-kit/picker-primitives'
import {
  ASSET_LIBRARY_CATEGORIES,
  collectLibraryTagPills,
  fetchAssetLibrary,
  projectLibraryMediaItems,
} from './publish-asset-library.js'

/**
 * Reuses OmniMux's shared Asset Library modal structure (`MediaPickerDialogBase` + `/omnimux/assets/library`)
 * for selecting compatible video/image files into the Publish Composer or Cover picker.
 */
export function PublishAssetLibraryModal({
  open,
  mediaKind = 'image',
  purpose = 'media',
  alreadyKeys = [],
  onClose,
  onConfirmItems,
  fetchAssets = fetchAssetLibrary,
  t,
}) {
  const [assets, setAssets] = useState([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const requestRevRef = useRef(0)

  useEffect(() => {
    if (!open) {
      requestRevRef.current += 1
      setLoading(false)
      return undefined
    }
    const rev = requestRevRef.current + 1
    requestRevRef.current = rev
    setLoadError('')
    setLoading(true)
    Promise.resolve()
      .then(() => fetchAssets())
      .then((rows) => {
        if (requestRevRef.current === rev) {
          setAssets(Array.isArray(rows) ? rows : [])
        }
      })
      .catch((err) => {
        if (requestRevRef.current === rev) {
          setAssets([])
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (requestRevRef.current === rev) {
          setLoading(false)
        }
      })
    return () => {
      if (requestRevRef.current === rev) {
        requestRevRef.current += 1
      }
    }
  }, [open, fetchAssets])

  const categoryLabels = useMemo(() => ({
    all: t('pubAssetCatAll'),
    character: t('pubAssetCatCharacter'),
    scene: t('pubAssetCatScene'),
    style: t('pubAssetCatStyle'),
    prop: t('pubAssetCatProp'),
    knowledge: t('pubAssetCatKnowledge'),
    custom: t('pubAssetCatCustom'),
  }), [t])

  const tabs = useMemo(
    () => [
      { id: 'all', label: categoryLabels.all },
      ...ASSET_LIBRARY_CATEGORIES.map((id) => ({ id, label: categoryLabels[id] })),
    ],
    [categoryLabels],
  )

  const pills = useMemo(
    () => collectLibraryTagPills(assets, { mediaKind, allLabel: categoryLabels.all }),
    [assets, mediaKind, categoryLabels.all],
  )

  const items = useMemo(
    () => projectLibraryMediaItems(assets, { mediaKind, categoryLabels, alreadyKeys }),
    [assets, mediaKind, categoryLabels, alreadyKeys],
  )

  const multiple = purpose === 'media' && mediaKind === 'image'
  const title = purpose === 'cover'
    ? t('pubAssetLibraryCoverTitle')
    : mediaKind === 'video'
      ? t('pubAssetLibraryVideoTitle')
      : t('pubAssetLibraryImageTitle')

  const formatHint = mediaKind === 'video' ? t('pubDropHintVideo') : t('pubDropHintImage')

  return (
    <MediaPickerDialogBase
      DialogComponent={ModalDialog}
      ButtonComponent={Button}
      open={open}
      onClose={onClose}
      title={title}
      tabs={tabs}
      defaultTab="all"
      tabsAriaLabel={t('pubAssetLibraryTitle')}
      items={items}
      multiple={multiple}
      pills={pills}
      toolbarHint={loadError || formatHint}
      searchPlaceholder={t('pubAssetSearchPlaceholder')}
      searchAriaLabel={t('pubAssetSearchPlaceholder')}
      loading={loading}
      loadingText={t('pubAssetLoading')}
      emptyText={loadError || t('pubAssetEmpty')}
      emptySearchText={t('pubAssetEmptySearch')}
      showUploadCard={false}
      alreadyLabel={t('pubAssetAlreadyAdded')}
      missingLabel={t('pubAssetMissing')}
      closeLabel={t('close')}
      cancelLabel={t('cancel')}
      confirmLabel={t('pubAssetConfirm')}
      quickConfirmOnDoubleClick={!multiple}
      selectionMetaFormatter={({ selectedCount }) => (
        multiple
          ? t('pubAssetSelectedCount').replace('{n}', String(selectedCount))
          : (selectedCount > 0 ? t('pubAssetSelectedSingle') : t('pubAssetPickOneHint'))
      )}
      onConfirm={async (picked) => {
        await onConfirmItems?.(picked)
      }}
    />
  )
}
