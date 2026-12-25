import { useEffect } from 'react'
import { PageHeader } from 'dsh-ui-kit'
import { InspirationSection } from './InspirationSection.jsx'
import { injectInspirationStyles } from './styles.js'

const TAB_ID = 'omnimux-inspiration:library'

/**
 * Inspiration workbench tab component in native ui-sidebar-right.
 * @param {{
 *   t: (key: string) => string,
 *   stage?: { getSnapshot: () => boolean, subscribe: Function, set: Function },
 *   visible?: boolean,
 * }} props
 */
export function InspirationStage({ t, stage, visible = true }) {
  useEffect(() => { injectInspirationStyles() }, [])
  const everOpened = true

  const handleClose = () => {
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (api && typeof api.closeTab === 'function') {
      api.closeTab(TAB_ID)
    } else {
      stage?.set?.(false)
    }
  }

  return (
    <div
      role="region"
      aria-label={t('title')}
      aria-hidden={visible ? undefined : 'true'}
      className="omnimux-inspiration-stage omx-stage-scroll"
      data-visible={visible ? 'true' : 'false'}
      style={{
        display: visible ? 'flex' : 'none',
        position: 'relative',
        width: '100%',
        height: '100%',
        flexDirection: 'column',
        overflowY: 'auto',
        overflowX: 'hidden',
      }}
    >
      <PageHeader
        title={t('title')}
      />
      <div className="omnimux-inspiration-stage-body">
        <InspirationSection t={t} active={visible} />
      </div>
    </div>
  )
}
