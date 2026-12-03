import { useState } from 'react'
import { Badge, Button, IconButton } from 'dsh-ui-kit'
import {
  CategoryIcon,
  IconChevronDown,
  IconChevronUp,
  IconClose,
  IconLock,
  IconShuffle,
  IconSparkle,
  IconUnlock,
  IconUpload,
} from '../icons.jsx'
import { filterOptionsForTier, visibleCategoriesForTier } from '../domain/taxonomy.js'
import { formatContractErrorMessage, formatSlotHintText } from '../domain/media-contract.js'

function getOptLabelKey(categoryId, opt) {
  if (categoryId === 'skin_tone') {
    if (opt.label_en === 'Fair') return 'Fair skin'
    if (opt.label_en === 'Light') return 'Light skin'
  }
  return opt.label_en
}

export function BuilderPanel({
  t,
  builder,
  taxonomy,
  busy,
  designImageContract,
  designMediaValidation,
  onPickReference,
  onGenerate,
  onOpenExpandedSummary,
}) {
  const [openCategories, setOpenCategories] = useState({
    __tier: true,
    gender: true,
    ethnicity_origin_base: true,
    skin_tone: true,
    animal_breed: true,
  })
  const categories = visibleCategoriesForTier(taxonomy, builder.tier)
  const tierOptions = taxonomy?.tier_group?.options || []

  const toggleCategory = (id) => {
    setOpenCategories((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const summaryText = builder.selectedLabels.length > 0
    ? builder.selectedLabels.map((item) => t(item.labelEn) || item.labelEn).join(', ')
    : t('No traits selected')

  const refSupported = designImageContract ? Boolean(designImageContract.supported) : true
  const designHint = designImageContract?.supported ? formatSlotHintText(t, designImageContract) : ''
  const hasMediaErrors = Boolean(designMediaValidation && !designMediaValidation.valid)

  return (
    <div className="inf-side-body">
      <div className="inf-side-scroll">
        <Button
          variant="ghost"
          className="inf-upload-dashed"
          disabled={!refSupported}
          data-disabled={!refSupported ? 'true' : 'false'}
          data-error={hasMediaErrors ? 'true' : 'false'}
          onClick={() => { if (refSupported) onPickReference() }}
          aria-label={refSupported ? t('Upload reference image') : t('Reference image unsupported by model')}
        >
          <span className="inf-upload-main">
            <span className="inf-row-wrap">
              {builder.referenceImage ? (
                <img src={builder.referenceImage} alt="" className="inf-ref-thumb" />
              ) : (
                <IconUpload size={15} />
              )}
              <span>
                {!refSupported
                  ? t('Reference image unsupported by model')
                  : (builder.referenceImage ? t('Change') : t('Upload reference image'))}
              </span>
            </span>
            {designHint ? <span className="inf-upload-box-hint">{designHint}</span> : null}
          </span>
          {!refSupported ? (
            <Badge variant="neutral" size="sm">{t('Unsupported')}</Badge>
          ) : builder.referenceImage ? (
            <Badge variant="brand" size="sm">{t('Uploaded')}</Badge>
          ) : (
            <Badge variant="neutral" size="sm">{t('Optional')}</Badge>
          )}
        </Button>

        {builder.referenceImage ? (
          <div className="inf-row-between">
            <span className="inf-card-caption">{t('Character settings applied to the sidebar')}</span>
            <Button size="xs" variant="ghost" leadingIcon={<IconClose size={12} />} onClick={() => builder.setReferenceImage('')}>
              {t('Clear')}
            </Button>
          </div>
        ) : null}

        {hasMediaErrors ? (
          <div className="inf-contract-error" role="alert">
            {designMediaValidation.errors.map((err, idx) => (
              <div key={`${err.code}-${idx}`}>{formatContractErrorMessage(t, err)}</div>
            ))}
          </div>
        ) : null}

        {/* Character Tier Section */}
        <section className="inf-acc" data-acc-id="__tier">
          <div className="inf-acc-head-row">
            <Button
              variant="ghost"
              size="sm"
              className="inf-acc-trigger"
              onClick={() => toggleCategory('__tier')}
              aria-expanded={openCategories.__tier !== false}
            >
              <span className="inf-acc-trigger-inner">
                <IconSparkle size={14} />
                <span className="inf-acc-title">{t('Character Type')}</span>
                <span className="inf-acc-count">{tierOptions.length}</span>
              </span>
            </Button>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={t('Toggle section')}
              onClick={() => toggleCategory('__tier')}
            >
              {openCategories.__tier !== false ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
            </IconButton>
          </div>
          {openCategories.__tier !== false ? (
            <div className="inf-acc-box">
              <div className="inf-opt-grid">
                {tierOptions.map((opt) => {
                  const selected = builder.tier === opt.id
                  return (
                    <Button
                      key={opt.id}
                      variant="ghost"
                      className="inf-opt-card"
                      data-tile-kind="tier"
                      data-tier-id={opt.id}
                      data-selected={selected ? 'true' : 'false'}
                      aria-pressed={selected}
                      onClick={() => builder.setTier(opt.id)}
                    >
                      <span className="inf-opt-inner">
                        <span className="inf-opt-thumb">
                          {opt.imageUrl ? <img src={opt.imageUrl} alt="" loading="lazy" /> : <IconSparkle size={16} />}
                        </span>
                        <span className="inf-opt-label">{t(opt.label_en)}</span>
                      </span>
                    </Button>
                  )
                })}
              </div>
            </div>
          ) : null}
        </section>

        {/* Taxonomy Trait Accordions */}
        {categories.map((cat) => {
          const options = filterOptionsForTier(cat, builder.tier)
          const selectedIds = builder.selection[cat.id] || []
          const isOpen = Boolean(openCategories[cat.id])
          const locked = builder.lockedCategories.includes(cat.id)
          const gridClass = cat.kind === 'text' ? 'inf-opt-grid inf-opt-grid-2' : 'inf-opt-grid'
          const tileKind = cat.id === 'gender' ? 'gender' : (cat.kind || 'media')

          return (
            <section key={cat.id} className="inf-acc" data-acc-id={cat.id}>
              <div className="inf-acc-head-row">
                <Button
                  variant="ghost"
                  size="sm"
                  className="inf-acc-trigger"
                  onClick={() => toggleCategory(cat.id)}
                  aria-expanded={isOpen}
                >
                  <span className="inf-acc-trigger-inner">
                    <CategoryIcon categoryId={cat.id} size={14} />
                    <span className="inf-acc-title">{t(cat.label_en)}</span>
                    <span className="inf-acc-count">
                      {selectedIds.length > 0 ? `${selectedIds.length}/${cat.max || 1}` : String(options.length)}
                    </span>
                  </span>
                </Button>
                <IconButton
                  size="xs"
                  variant="ghost"
                  aria-label={locked ? t('Unlock category') : t('Lock category')}
                  onClick={() => builder.toggleLock(cat.id)}
                >
                  {locked ? <IconLock size={12} /> : <IconUnlock size={12} />}
                </IconButton>
                <IconButton
                  size="xs"
                  variant="ghost"
                  aria-label={t('Toggle section')}
                  onClick={() => toggleCategory(cat.id)}
                >
                  {isOpen ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
                </IconButton>
              </div>
              {isOpen ? (
                <div className="inf-acc-box">
                  <div className={gridClass}>
                    {options.map((opt) => {
                      const selected = selectedIds.includes(opt.id)
                      const labelKey = getOptLabelKey(cat.id, opt)
                      return (
                        <Button
                          key={opt.id}
                          variant="ghost"
                          className={cat.kind === 'text' ? 'inf-opt-card inf-opt-text-only' : 'inf-opt-card'}
                          data-tile-kind={tileKind}
                          data-option-id={opt.id}
                          data-selected={selected ? 'true' : 'false'}
                          aria-pressed={selected}
                          onClick={() => builder.toggleOption(cat, opt.id)}
                        >
                          <span className="inf-opt-inner">
                            {cat.kind === 'color' ? (
                              <span className="inf-opt-thumb">
                                <span className="inf-swatch" style={{ '--inf-swatch': opt.swatch }} />
                              </span>
                            ) : cat.kind === 'media' && opt.imageUrl ? (
                              <span className="inf-opt-thumb">
                                <img src={opt.imageUrl} alt="" loading="lazy" />
                              </span>
                            ) : null}
                            <span className="inf-opt-label">{t(labelKey)}</span>
                          </span>
                        </Button>
                      )
                    })}
                  </div>
                </div>
              ) : null}
            </section>
          )
        })}
      </div>

      {/* Pinned Bottom Generate Bar */}
      <div className="inf-gen-bar">
        {!builder.validation.valid ? (
          <Badge variant="warning" size="sm">
            {t(builder.validation.conflicts[0]?.messageKey || 'Incompatible trait combination')}
          </Badge>
        ) : null}
        <div className="inf-summary-box">
          <div className="inf-summary-head">
            <span>{t('Selected traits')}</span>
            <span className="inf-summary-actions">
              <Button size="xs" variant="ghost" onClick={() => (onOpenExpandedSummary ? onOpenExpandedSummary() : builder.setExpanded((v) => !v))}>
                {builder.expanded ? t('Show less') : t('Show more')}
              </Button>
              <Button size="xs" variant="ghost" onClick={builder.resetTraits}>
                {t('Reset traits')}
              </Button>
            </span>
          </div>
          <div className="inf-summary-text" data-expanded={builder.expanded ? 'true' : 'false'}>
            {summaryText}
          </div>
        </div>

        <div className="inf-gen-actions">
          <IconButton
            variant="secondary"
            className="inf-pill-cta"
            aria-label={t('Randomize traits')}
            title={t('Randomize traits')}
            onClick={builder.randomize}
          >
            <IconShuffle size={15} />
          </IconButton>
          <Button
            variant="primary"
            className="inf-cta-primary"
            disabled={busy || !builder.validation.valid || hasMediaErrors}
            loading={busy}
            onClick={onGenerate}
          >
            {builder.referenceImage || builder.lookDirty ? t('Apply changes') : t('Generate character')}
          </Button>
        </div>
      </div>
    </div>
  )
}
