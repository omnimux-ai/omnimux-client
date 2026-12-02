import { useMemo, useState } from 'react'
import { Badge, Button, EmptyState, IconButton } from 'dsh-ui-kit'
import { IconSparkle, IconTrash, IconVideoFilm } from '../icons.jsx'

export function ExplorePanel({
  t,
  presets,
  motionExplore,
  localPresets = [],
  onSelectPreset,
  onSelectMotionExplore,
  onApplyLocalPreset,
  onDeleteLocalPreset,
  onSwitchToMotion,
}) {
  const [subFilter, setSubFilter] = useState('all')
  const presetItems = useMemo(() => presets?.items || [], [presets])
  const motionItems = useMemo(
    () => [
      ...(motionExplore?.presets || []).map((item) => ({ ...item, sourceGroup: 'preset' })),
      ...(motionExplore?.community || []).map((item) => ({ ...item, sourceGroup: 'community' })),
    ],
    [motionExplore],
  )

  return (
    <div className="inf-stack-md">
      <section className="inf-hero">
        <div>
          <h2 className="inf-hero-title">{t('AI Influencers')}</h2>
          <p className="inf-hero-desc">
            {t('Build your AI influencer with the face, body, and style you want. Choose a motion preset and watch them perform it in a video ready to share.')}
          </p>
        </div>
        <Button variant="primary" leadingIcon={<IconVideoFilm size={15} />} onClick={onSwitchToMotion}>
          {t('Motion video')}
        </Button>
      </section>

      <div className="inf-chips-row">
        {[
          { id: 'all', label: t('All references') },
          { id: 'presets', label: t('Character design') },
          { id: 'motion', label: t('Motion video') },
          ...(localPresets.length > 0 ? [{ id: 'local', label: t('Local presets') }] : []),
        ].map((item) => (
          <Button
            key={item.id}
            size="xs"
            variant="outline"
            className="inf-chip-btn"
            data-active={subFilter === item.id ? 'true' : 'false'}
            onClick={() => setSubFilter(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>

      {/* Local User-Saved Presets */}
      {(subFilter === 'all' || subFilter === 'local') && localPresets.length > 0 ? (
        <section className="inf-stack-sm">
          <div className="inf-row-between">
            <span className="inf-section-label">{t('Local presets')}</span>
            <Badge variant="neutral" size="sm">{localPresets.length}</Badge>
          </div>
          <div className="inf-grid-cards">
            {localPresets.map((lp) => (
              <article key={lp.id} className="inf-card">
                <div className="inf-card-media" onClick={() => onApplyLocalPreset(lp)}>
                  {lp.previewUrl ? <img src={lp.previewUrl} alt={lp.name} loading="lazy" /> : null}
                </div>
                <div className="inf-card-foot">
                  <div className="inf-card-title">{lp.name}</div>
                  <div className="inf-card-actions">
                    <Button size="xs" variant="secondary" onClick={() => onApplyLocalPreset(lp)}>
                      {t('Apply')}
                    </Button>
                    <IconButton
                      size="xs"
                      variant="ghost"
                      aria-label={t('Delete local preset')}
                      onClick={() => onDeleteLocalPreset(lp.id)}
                    >
                      <IconTrash size={12} />
                    </IconButton>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {/* Character Presets */}
      {(subFilter === 'all' || subFilter === 'presets') && presetItems.length > 0 ? (
        <section className="inf-stack-sm">
          <div className="inf-row-between">
            <span className="inf-section-label">{t('Character design')}</span>
            <Badge variant="neutral" size="sm">{presetItems.length}</Badge>
          </div>
          <div className="inf-grid-cards">
            {presetItems.map((preset) => (
              <article key={preset.id} className="inf-card">
                <div className="inf-card-media" onClick={() => onSelectPreset(preset)}>
                  {preset.preview?.path ? (
                    <img src={preset.preview.path} alt={t(preset.name)} loading="lazy" />
                  ) : null}
                </div>
                <div className="inf-card-foot">
                  <div className="inf-card-title">{t(preset.name)}</div>
                  <div className="inf-card-actions">
                    <Button size="xs" variant="secondary" leadingIcon={<IconSparkle size={12} />} onClick={() => onSelectPreset(preset)}>
                      {t('Preview')}
                    </Button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {/* Motion Explore Presets */}
      {(subFilter === 'all' || subFilter === 'motion') && motionItems.length > 0 ? (
        <section className="inf-stack-sm">
          <div className="inf-row-between">
            <span className="inf-section-label">{t('Motion video')}</span>
            <Badge variant="neutral" size="sm">{motionItems.length}</Badge>
          </div>
          <div className="inf-grid-cards">
            {motionItems.map((item) => (
              <article key={item.id} className="inf-card">
                <div className="inf-card-media inf-card-media-video" onClick={() => onSelectMotionExplore(item)}>
                  {item.thumbPath ? (
                    <img src={item.thumbPath} alt={t(item.title)} loading="lazy" />
                  ) : null}
                </div>
                <div className="inf-card-foot">
                  <div className="inf-card-title">{t(item.title)}</div>
                  <div className="inf-card-actions">
                    <Button size="xs" variant="secondary" onClick={() => onSelectMotionExplore(item)}>
                      {item.mode === 'replace' ? t('Object swap') : t('Motion transfer')}
                    </Button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {presetItems.length === 0 && motionItems.length === 0 && localPresets.length === 0 ? (
        <EmptyState title={t('No presets available')} description={t('Use sidebar traits to generate a new character')} />
      ) : null}
    </div>
  )
}
