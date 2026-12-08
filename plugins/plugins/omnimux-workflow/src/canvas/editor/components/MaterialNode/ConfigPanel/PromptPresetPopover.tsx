import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, BookMarked, ListPlus, Search, Trash2, X } from 'lucide-react';
import type { MaterialType } from '../../../../../shared/canvasTypes.ts';
import { useT } from '../../../../i18n';
import { useCanvasDismissLayer } from '../../../utils/canvasDismissLayer.ts';
import {
  BUILTIN_PROMPT_PRESETS,
  PROMPT_PRESET_CATEGORIES,
  type PromptPresetCategoryId,
} from '../../../data/builtinPromptPresets.ts';
import {
  applyPromptPresetPreservingRefs,
  deleteCustomPreset,
  readCustomPresets,
  readRecentPresetIds,
  recordRecentPreset,
  resolveBuiltinPresetCopy,
  saveCustomPreset,
  stripPromptRefTokens,
  type CustomPromptPreset,
} from '../../../utils/promptPresetStore.ts';

export interface PromptPresetPopoverProps {
  currentPrompt: string;
  materialType: MaterialType;
  disabled?: boolean;
  onApplyPrompt: (nextPrompt: string) => void;
  onSpawnTextNode: (title: string, content: string) => void;
}

type PresetTab = 'official' | 'custom' | 'recent';

interface NormalizedPresetItem {
  id: string;
  category: PromptPresetCategoryId;
  title: string;
  template: string;
  isCustom: boolean;
}

const PromptPresetPopover: React.FC<PromptPresetPopoverProps> = ({
  currentPrompt,
  materialType,
  disabled = false,
  onApplyPrompt,
  onSpawnTextNode,
}) => {
  const t = useT();
  const locale = t('preset.dialogTitle') === 'Prompt Presets' ? 'en' : 'zh';
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PresetTab>('official');
  const [category, setCategory] = useState<'all' | PromptPresetCategoryId>('all');
  const [query, setQuery] = useState('');
  const [saveTitle, setSaveTitle] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [customPresets, setCustomPresets] = useState<CustomPromptPreset[]>(() => readCustomPresets());
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecentPresetIds());

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setCustomPresets(readCustomPresets());
    setRecentIds(readRecentPresetIds());
    setSaveError(null);
  }, [open]);

  useCanvasDismissLayer({
    open,
    containsTarget: (target) => Boolean(
      triggerRef.current?.contains(target) || popoverRef.current?.contains(target),
    ),
    onDismiss: () => setOpen(false),
    returnFocusRef: triggerRef,
  });

  const allNormalized = useMemo<NormalizedPresetItem[]>(() => {
    const builtins: NormalizedPresetItem[] = BUILTIN_PROMPT_PRESETS.map((preset) => {
      const copy = resolveBuiltinPresetCopy(preset, locale);
      return {
        id: preset.id,
        category: preset.category,
        title: copy.title,
        template: copy.template,
        isCustom: false,
      };
    });
    const customs: NormalizedPresetItem[] = customPresets.map((preset) => ({
      id: preset.id,
      category: preset.category,
      title: preset.title,
      template: preset.template,
      isCustom: true,
    }));
    return [...customs, ...builtins];
  }, [customPresets, locale]);

  const categoryLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of PROMPT_PRESET_CATEGORIES) {
      map.set(cat.id, locale === 'en' ? cat.labelEn : cat.labelZh);
    }
    return map;
  }, [locale]);

  const visibleItems = useMemo(() => {
    let pool: NormalizedPresetItem[];
    if (tab === 'official') {
      pool = allNormalized.filter((item) => !item.isCustom);
    } else if (tab === 'custom') {
      pool = allNormalized.filter((item) => item.isCustom);
    } else {
      const byId = new Map(allNormalized.map((item) => [item.id, item]));
      pool = recentIds.map((id) => byId.get(id)).filter((item): item is NormalizedPresetItem => Boolean(item));
    }

    if (category !== 'all') {
      pool = pool.filter((item) => item.category === category);
    }
    const q = query.trim().toLowerCase();
    if (q) {
      pool = pool.filter(
        (item) => item.title.toLowerCase().includes(q) || item.template.toLowerCase().includes(q),
      );
    }
    return pool;
  }, [allNormalized, category, query, recentIds, tab]);

  const handleApply = useCallback(
    (item: NormalizedPresetItem, mode: 'replace' | 'append') => {
      const next = applyPromptPresetPreservingRefs(currentPrompt, item.template, mode);
      onApplyPrompt(next);
      setRecentIds(recordRecentPreset(item.id));
      setOpen(false);
    },
    [currentPrompt, onApplyPrompt],
  );

  const handleSpawn = useCallback(
    (item: NormalizedPresetItem) => {
      onSpawnTextNode(item.title, item.template);
      setRecentIds(recordRecentPreset(item.id));
      setOpen(false);
    },
    [onSpawnTextNode],
  );

  const handleSaveCustom = useCallback(() => {
    const cleanBody = stripPromptRefTokens(currentPrompt);
    if (!cleanBody) {
      setSaveError(t('preset.saveEmptyBody'));
      return;
    }
    const title = saveTitle.trim();
    if (!title) {
      setSaveError(t('preset.saveEmptyTitle'));
      return;
    }
    const fallbackCat: PromptPresetCategoryId =
      category !== 'all'
        ? category
        : materialType === 'video'
          ? 'product-i2v'
          : materialType === 'text' || materialType === 'audio'
            ? 'ugc-script'
            : 'ecommerce-hero';
    const nextList = saveCustomPreset({ title, template: cleanBody, category: fallbackCat });
    setCustomPresets(nextList);
    setSaveTitle('');
    setSaveError(null);
    setTab('custom');
  }, [category, currentPrompt, materialType, saveTitle, t]);

  const handleDeleteCustom = useCallback((id: string) => {
    setCustomPresets(deleteCustomPreset(id));
  }, []);

  const stopBubble = (event: React.SyntheticEvent) => {
    event.stopPropagation();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="wf-config-panel__header-chip nodrag"
        data-testid="wf-prompt-preset-btn"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t('preset.triggerTooltip')}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
      >
        <BookMarked size={13} aria-hidden="true" />
        <span>{t('preset.triggerLabel')}</span>
      </button>

      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="wf-modal-overlay wf-canvas-root nodrag nopan"
              onClick={() => setOpen(false)}
              onWheel={stopBubble}
              onMouseDown={stopBubble}
              onPointerDown={stopBubble}
            >
              <div
                ref={popoverRef}
                className="wf-modal-card wf-preset-modal nodrag nopan nowheel"
                data-testid="wf-prompt-preset-popover"
                role="dialog"
                aria-modal="true"
                aria-label={t('preset.dialogTitle')}
                onClick={stopBubble}
                onPointerDown={stopBubble}
                onMouseDown={stopBubble}
                onWheel={stopBubble}
              >
                <div className="wf-preset-modal__head">
                  <div className="wf-preset-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      className="wf-preset-tab"
                      data-testid="wf-preset-tab-official"
                      aria-selected={tab === 'official'}
                      onClick={() => setTab('official')}
                    >
                      {t('preset.tabOfficial')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className="wf-preset-tab"
                      data-testid="wf-preset-tab-custom"
                      aria-selected={tab === 'custom'}
                      onClick={() => setTab('custom')}
                    >
                      {t('preset.tabCustom')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className="wf-preset-tab"
                      data-testid="wf-preset-tab-recent"
                      aria-selected={tab === 'recent'}
                      onClick={() => setTab('recent')}
                    >
                      {t('preset.tabRecent')}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="wf-modal-close"
                    aria-label={t('preset.close')}
                    onClick={() => setOpen(false)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>

                <div className="wf-preset-modal__toolbar">
                  <div className="wf-preset-search-wrap">
                    <Search size={14} className="wf-preset-search__icon" aria-hidden="true" />
                    <input
                      type="search"
                      className="wf-preset-search"
                      data-testid="wf-preset-search-input"
                      value={query}
                      placeholder={t('preset.searchPlaceholder')}
                      aria-label={t('preset.searchPlaceholder')}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </div>

                  <div className="wf-preset-cats">
                    {PROMPT_PRESET_CATEGORIES.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        className="wf-preset-cat"
                        data-preset-cat={cat.id}
                        aria-pressed={category === cat.id}
                        onClick={() => setCategory(cat.id)}
                      >
                        {locale === 'en' ? cat.labelEn : cat.labelZh}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="wf-preset-grid" data-testid="wf-preset-list">
                  {visibleItems.length === 0 ? (
                    <div className="wf-preset-empty" data-testid="wf-preset-empty">
                      {t('preset.empty')}
                    </div>
                  ) : (
                    visibleItems.map((item) => (
                      <div key={item.id} className="wf-preset-card" data-testid="wf-preset-item">
                        <div
                          className="wf-preset-card__surface"
                          onClick={() => handleApply(item, 'replace')}
                        >
                          <div className="wf-preset-card__tools" onClick={stopBubble}>
                            <button
                              type="button"
                              className="wf-preset-tool-btn"
                              data-testid="wf-preset-append-btn"
                              title={t('preset.actionAppend')}
                              aria-label={t('preset.actionAppend')}
                              onClick={() => handleApply(item, 'append')}
                            >
                              <ListPlus size={13} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="wf-preset-tool-btn"
                              data-testid="wf-preset-spawn-btn"
                              title={t('preset.actionSpawnText')}
                              aria-label={t('preset.actionSpawnText')}
                              onClick={() => handleSpawn(item)}
                            >
                              <ArrowUpRight size={13} aria-hidden="true" />
                            </button>
                            {item.isCustom ? (
                              <button
                                type="button"
                                className="wf-preset-tool-btn wf-preset-tool-btn--danger"
                                data-testid="wf-preset-delete-btn"
                                title={t('preset.actionDelete')}
                                aria-label={t('preset.actionDelete')}
                                onClick={() => handleDeleteCustom(item.id)}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>

                          <div className="wf-preset-card__excerpt">{item.template}</div>

                          <div className="wf-preset-card__cta-wrap">
                            <button
                              type="button"
                              className="wf-preset-card__cta"
                              data-testid="wf-preset-apply-btn"
                              onClick={(event) => {
                                event.stopPropagation();
                                handleApply(item, 'replace');
                              }}
                            >
                              {t('preset.actionApply')}
                            </button>
                          </div>
                        </div>

                        <div className="wf-preset-card__meta">
                          <span className="wf-preset-card__title" title={item.title}>{item.title}</span>
                          <span className="wf-preset-card__cat">
                            {categoryLabelById.get(item.category) ?? item.category}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="wf-preset-footer">
                  {saveError ? (
                    <div className="wf-preset-footer__err" role="alert">
                      {saveError}
                    </div>
                  ) : null}
                  <div className="wf-preset-footer__row">
                    <input
                      type="text"
                      className="wf-preset-save-input"
                      data-testid="wf-preset-save-title-input"
                      value={saveTitle}
                      placeholder={t('preset.savePlaceholder')}
                      aria-label={t('preset.savePlaceholder')}
                      onChange={(event) => {
                        setSaveTitle(event.target.value);
                        if (saveError) setSaveError(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          handleSaveCustom();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="wf-preset-save-btn"
                      data-testid="wf-preset-save-btn"
                      onClick={handleSaveCustom}
                    >
                      {t('preset.actionSave')}
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
};

export default memo(PromptPresetPopover);
