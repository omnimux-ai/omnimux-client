import { useMemo, useState } from 'react'
import { Button, EmptyState } from 'dsh-ui-kit'
import { IconPlayFilled } from '../icons.jsx'

function handleCardKeyDown(e, action) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    action()
  }
}

export function ExplorePanel({
  t,
  presets,
  motionExplore,
  localPresets = [],
  onSelectPreset,
  onSelectMotionExplore,
}) {
  const [activeTab, setActiveTab] = useState('presets') // presets | motionPresets | community | local
  const presetItems = useMemo(() => presets?.items || [], [presets])
  const motionPresetItems = useMemo(() => motionExplore?.presets || [], [motionExplore])
  const communityItems = useMemo(() => motionExplore?.community || [], [motionExplore])

  const heroCards = useMemo(() => {
    const heroIds = Array.isArray(motionExplore?.hero) ? motionExplore.hero : []
    const byId = new Map(motionPresetItems.map((item) => [item.id, item]))
    const picked = heroIds.map((id) => byId.get(id)).filter((item) => item?.thumbPath)
    if (picked.length >= 5) {
      return picked.slice(0, 5).map((item) => ({ id: item.id, src: item.thumbPath, title: t(item.title) }))
    }
    const fallback = presetItems
      .filter((p) => p.preview?.path)
      .slice(0, 5)
      .map((p) => ({ id: p.id, src: p.preview.path, title: t(p.name) }))
    return fallback
  }, [motionExplore, motionPresetItems, presetItems, t])

  const resolvedTab = activeTab === 'local' && localPresets.length === 0 ? 'presets' : activeTab

  const tabOptions = [
    { id: 'presets', label: t('AI Influencers') },
    { id: 'motionPresets', label: t('Motion presets') },
    { id: 'community', label: t('Community trends') },
    ...(localPresets.length > 0 ? [{ id: 'local', label: t('Local presets') }] : []),
  ]

  const activeVideoItems = resolvedTab === 'community' ? communityItems : motionPresetItems

  return (
    <div className="inf-stack-md">
      <section className="inf-explore-hero">
        {heroCards.length > 0 ? (
          <div className="inf-hero-fan" aria-hidden="true">
            {heroCards.map((card, idx) => (
              <div key={card.id} className="inf-fan-card" data-fan-index={String(idx)}>
                <img src={card.src} alt="" loading="lazy" />
              </div>
            ))}
          </div>
        ) : null}

        <h2 className="inf-hero-title">{t('Your influencer, your viral hit')}</h2>
        <p className="inf-hero-desc">
          {t('Build your AI influencer with the face, body, and style you want. Choose a motion preset and watch them perform it in a video ready to share.')}
        </p>

        <div className="inf-explore-tabs" role="tablist" aria-label={t('Explore')}>
          {tabOptions.map((tab) => (
            <Button
              key={tab.id}
              size="sm"
              variant="ghost"
              role="tab"
              aria-selected={resolvedTab === tab.id}
              className="inf-explore-pill"
              data-active={resolvedTab === tab.id ? 'true' : 'false'}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </Button>
          ))}
        </div>
      </section>

      {resolvedTab === 'presets' ? (
        presetItems.length > 0 ? (
          <div className="inf-grid-cards" data-explore-grid="presets">
            {presetItems.map((preset) => (
              <div
                key={preset.id}
                role="button"
                tabIndex={0}
                className="inf-media-card"
                data-kind="portrait"
                aria-label={t(preset.name)}
                onClick={() => onSelectPreset(preset)}
                onKeyDown={(e) => handleCardKeyDown(e, () => onSelectPreset(preset))}
              >
                {preset.preview?.path ? (
                  <img src={preset.preview.path} alt={t(preset.name)} loading="lazy" />
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <EmptyState title={t('No presets available')} description={t('Use sidebar traits to generate a new character')} />
        )
      ) : null}

      {resolvedTab === 'motionPresets' || resolvedTab === 'community' ? (
        activeVideoItems.length > 0 ? (
          <div className="inf-grid-cards" data-explore-grid={resolvedTab}>
            {activeVideoItems.map((item) => (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                className="inf-media-card"
                data-kind="video"
                aria-label={t(item.title)}
                onClick={() => onSelectMotionExplore(item)}
                onKeyDown={(e) => handleCardKeyDown(e, () => onSelectMotionExplore(item))}
              >
                {item.thumbPath ? (
                  <img src={item.thumbPath} alt={t(item.title)} loading="lazy" />
                ) : null}
                {item.durationSec ? (
                  <span className="inf-video-dur-pill">{`${item.durationSec}s`}</span>
                ) : null}
                <span className="inf-play-circle" aria-hidden="true">
                  <IconPlayFilled size={18} />
                </span>
                <div className="inf-card-scrim-foot">{t(item.title)}</div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState title={t('No motion presets found')} description={t('Use sidebar traits to generate a new character')} />
        )
      ) : null}

      {resolvedTab === 'local' ? (
        localPresets.length > 0 ? (
          <div className="inf-grid-cards" data-explore-grid="local">
            {localPresets.map((lp) => {
              const openLocalPreset = () => onSelectPreset({
                ...lp,
                isLocal: true,
                preview: { path: lp.previewUrl },
                sheet: { path: lp.previewUrl },
              })
              return (
                <div
                  key={lp.id}
                  role="button"
                  tabIndex={0}
                  className="inf-media-card"
                  data-kind="portrait"
                  aria-label={lp.name}
                  onClick={openLocalPreset}
                  onKeyDown={(e) => handleCardKeyDown(e, openLocalPreset)}
                >
                  <span className="inf-local-pill">{t('Local')}</span>
                  {lp.previewUrl ? <img src={lp.previewUrl} alt={lp.name} loading="lazy" /> : null}
                </div>
              )
            })}
          </div>
        ) : (
          <EmptyState title={t('No local presets yet')} description={t('Use sidebar traits to generate a new character')} />
        )
      ) : null}
    </div>
  )
}
