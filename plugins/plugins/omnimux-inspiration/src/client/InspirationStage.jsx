import { useEffect } from 'react'
import { PageHeader } from 'dsh-ui-kit'
import { InspirationSection } from './InspirationSection.jsx'
import { injectInspirationStyles } from './styles.js'

/**
 * Inspiration workbench tab component in native ui-sidebar-right.
 * @param {{
 *   t: (key: string) => string,
 *   visible?: boolean,
 * }} props
 */
export function InspirationStage({ t, visible = true }) {
  useEffect(() => { injectInspirationStyles() }, [])
  // Mounted on first open by the native workbench host and kept alive via display:none (see docs/contracts/stage-guards.md).
  const everOpened = true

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
