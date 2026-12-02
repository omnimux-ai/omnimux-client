export function styleThumbnails(presets = [], limit = 3) {
  return (Array.isArray(presets) ? presets : [])
    .flatMap((preset) => {
      const thumbUrl = preset?.previewImageUrl || preset?.thumbUrl || ''
      return thumbUrl ? [{ id: preset.id, thumbUrl }] : []
    })
    .slice(0, limit)
}
