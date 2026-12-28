import { useEffect, useRef, useState } from 'react'

// Read-only bundle inventory (PRD D1): install / remove actions live on the
// Apps shelf cards. This Settings tab only lists what the omnimux profile
// holds, including protected bundles.

/**
 * @param {{ t: (key: string) => string }} props
 */
export function DshPluginsSection({ t }) {
  const [loading, setLoading] = useState(true)
  const [available, setAvailable] = useState(false)
  const [plugins, setPlugins] = useState([])
  const [error, setError] = useState('')
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    const refresh = async () => {
      try {
        const response = await fetch('/omnimux/plugins')
        let json = {}
        try {
          json = await response.json()
        } catch {
          json = { error: `HTTP ${String(response.status)}` }
        }
        if (cancelled || !mountedRef.current) return
        setAvailable(json.available === true)
        setPlugins(Array.isArray(json.plugins) ? json.plugins : [])
        if (!response.ok && typeof json.error === 'string' && json.error) setError(json.error)
      } catch (caught) {
        if (!cancelled && mountedRef.current) {
          setError(caught instanceof Error ? caught.message : String(caught))
        }
      } finally {
        if (!cancelled && mountedRef.current) setLoading(false)
      }
    }
    void refresh()
    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [])

  if (loading) {
    return (
      <div className="omnimux-dsh-plugins-page">
        <h2 className="omnimux-dsh-plugins-title">{t('dshPlugins.title')}</h2>
        <p className="omnimux-dsh-plugins-muted" role="status">{t('profile.loading')}</p>
      </div>
    )
  }

  if (!available && plugins.length === 0 && error === '') {
    return (
      <div className="omnimux-dsh-plugins-page">
        <h2 className="omnimux-dsh-plugins-title">{t('dshPlugins.title')}</h2>
        <p className="omnimux-dsh-plugins-muted">{t('dshPlugins.desktopOnly')}</p>
      </div>
    )
  }

  return (
    <div className="omnimux-dsh-plugins-page">
      <h2 className="omnimux-dsh-plugins-title">{t('dshPlugins.title')}</h2>
      <p className="omnimux-dsh-plugins-muted">{t('dshPlugins.readonlyHint')}</p>
      <ul className="omnimux-dsh-plugins-list">
        {plugins.map((plugin) => (
          <li key={plugin.name} className="omnimux-dsh-plugins-row">
            <span>{plugin.name}{plugin.protected ? ` (${t('dshPlugins.protected')})` : ''}</span>
          </li>
        ))}
      </ul>
      {error !== '' ? <p className="omnimux-dsh-plugins-muted">{error}</p> : null}
    </div>
  )
}
