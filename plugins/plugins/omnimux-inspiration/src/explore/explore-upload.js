/**
 * Upload an Explore modal local file (target video or reference image/video)
 * into managed inspiration media storage so the composer receives a durable
 * local stream URL instead of a transient filename string.
 *
 * @param {File | Blob} file
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ id: string, name: string, mimeType: string, size: number, path: string, url: string }>}
 */
export async function uploadExploreAttachment(file, fetchImpl = fetch) {
  if (!file) {
    throw new Error('请选择有效的本地文件')
  }
  const filename = typeof file.name === 'string' && file.name.trim() ? file.name.trim() : 'upload.bin'
  const mimeType = typeof file.type === 'string' && file.type.trim() ? file.type.trim() : 'application/octet-stream'
  const response = await fetchImpl('/omnimux/inspiration/local/explore-attachments', {
    method: 'POST',
    headers: {
      'Content-Type': mimeType,
      'X-Filename': encodeURIComponent(filename),
    },
    body: file,
  })
  let payload = null
  try {
    payload = await response.json()
  } catch (err) {
    console.warn('[explore-upload] response JSON parse failed:', err?.message || err)
  }
  if (!response?.ok || !payload?.data?.url) {
    const reason = typeof payload?.error === 'string' && payload.error.trim()
      ? payload.error.trim()
      : `上传失败（${response?.status ?? 'network'}）`
    throw new Error(reason)
  }
  return payload.data
}
