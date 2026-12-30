import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createCascadeAimController } from './cascadeMenuAim.js';
import {
  defaultMediaChannel,
  imageParameterOptions,
  normalizeVideoDuration,
  parseCatalogToCascade,
  videoParameterOptions,
} from './MediaViewerComposerData.js';
import { findCatalogModelMatch } from './prompt-catalog-model.js';

/**
 * 媒体生成配置控件（模型级联 + 参数面板）**唯一真源**。
 *
 * 原实现整体内联在 `MediaViewerComposer.jsx` 里，只服务媒体面板。输入框下方的
 * 快捷方式也需要同一套「模型 / 参数」配置，因此把可复用的部分抽到这里，
 * 由两处共同消费：媒体面板（保持原有行为与 DOM 不变）与输入框快捷方式。
 *
 * 抽共享时**不新建第二套参数 UI、也不新建第二套模型选择逻辑**：
 * 级联数据只取自 `/omnimux/model-catalog`；目录不可用时不显示旧模型、不静默提交。
 * 类名仍是 `.omx-capsule-trigger` / `.omx-popover-shell` / `.omx-cascade-panel` /
 * `.omx-params-panel`，样式仍来自 `media-viewer/styles.js`。
 */

/** 「生成方式」按钮支持的档位（快捷方式里这两条明确是视频，因此可只留视频）。 */
export const MEDIA_MODES = Object.freeze(['image', 'video']);

/**
 * 媒体生成配置状态机：模式、级联目录、当前模型/版本、图像与视频参数。
 *
 * @param {{ initialMode?: 'image' | 'video' }} [options]
 * @returns {object} 配置状态与 setter，供 `MediaConfigControls` 与提交方共同读取
 */
export function useMediaGenerationConfig({ initialMode = 'image' } = {}) {
  const [mode, setMode] = useState(MEDIA_MODES.includes(initialMode) ? initialMode : 'image');
  // 外部改配置（聊天提示词块一键填入并切模式）时，展开的浮层会挡住新值。
  // 用递增计数当「关浮层」信号，浮层状态仍留在面板内部，不提到调用方。
  const [popoverEpoch, setPopoverEpoch] = useState(0);
  const closePopovers = useCallback(() => setPopoverEpoch((n) => n + 1), []);

  const [catalogMap, setCatalogMap] = useState({ image: [], video: [] });
  const [catalogStatus, setCatalogStatus] = useState({ image: 'loading', video: 'loading' });
  const [catalogDefaults, setCatalogDefaults] = useState({ image: '', video: '' });
  const [catalogError, setCatalogError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const retryCatalog = useCallback(() => setReloadNonce((value) => value + 1), []);

  useEffect(() => {
    let alive = true;
    setCatalogStatus({ image: 'loading', video: 'loading' });
    async function loadCatalog() {
      try {
        const resp = await fetch('/omnimux/model-catalog');
        if (!resp.ok) {
          if (alive) {
            setCatalogStatus({ image: 'unavailable', video: 'unavailable' });
            setCatalogError(`模型目录加载失败（${resp.status}）`);
          }
          return;
        }
        const data = await resp.json();
        if (!alive || !data || typeof data !== 'object') return;
        const imageRows = Array.isArray(data.image) ? data.image : [];
        const videoRows = Array.isArray(data.video) ? data.video : [];
        setCatalogMap({
          image: imageRows.length ? parseCatalogToCascade(imageRows) : [],
          video: videoRows.length ? parseCatalogToCascade(videoRows) : [],
        });
        setCatalogStatus({
          image: imageRows.length ? 'ready' : 'unavailable',
          video: videoRows.length ? 'ready' : 'unavailable',
        });
        setCatalogDefaults({
          image: typeof data.defaults?.image === 'string' ? data.defaults.image : '',
          video: typeof data.defaults?.video === 'string' ? data.defaults.video : '',
        });
        setCatalogError(imageRows.length || videoRows.length ? '' : '模型目录为空');
      } catch (error) {
        console.warn('[MediaConfigControls] model catalog unavailable:', error?.message || error);
        if (alive) {
          setCatalogStatus({ image: 'unavailable', video: 'unavailable' });
          setCatalogError('模型目录加载失败');
        }
      }
    }
    loadCatalog();
    const onCatalogUpdated = () => setReloadNonce((value) => value + 1);
    window.addEventListener('omnimux:model-catalog-updated', onCatalogUpdated);
    return () => {
      alive = false;
      window.removeEventListener('omnimux:model-catalog-updated', onCatalogUpdated);
    };
  }, [reloadNonce]);

  const catalogLive = useMemo(() => ({
    image: catalogStatus.image === 'ready',
    video: catalogStatus.video === 'ready',
  }), [catalogStatus]);

  const currentCascadeList = useMemo(() => catalogMap[mode] || [], [catalogMap, mode]);
  const [brand, setBrand] = useState(undefined);
  const [model, setModel] = useState(undefined);
  const [channel, setChannel] = useState(undefined);
  const [hoveredBrand, setHoveredBrand] = useState(undefined);
  const [hoveredModel, setHoveredModel] = useState(undefined);
  const selectionRef = useRef({ modelId: '', channelId: '' });
  const pendingModelKeyRef = useRef(null);

  const selectPreferredModel = useCallback((targetMode, rawModelKey) => {
    const cleanKey = typeof rawModelKey === 'string' ? rawModelKey.trim() : '';
    if (!cleanKey) {
      pendingModelKeyRef.current = null;
      return;
    }
    const normalizedMode = MEDIA_MODES.includes(targetMode) ? targetMode : mode;
    pendingModelKeyRef.current = { mode: normalizedMode, modelKey: cleanKey };
    const list = catalogMap[normalizedMode] || [];
    if (normalizedMode === mode && list.length > 0) {
      const matched = findCatalogModelMatch(list, cleanKey);
      pendingModelKeyRef.current = null;
      if (matched) {
        setBrand(matched.brand);
        setModel(matched.model);
        setChannel(matched.channel || defaultMediaChannel(matched.model));
        setHoveredBrand(matched.brand);
        setHoveredModel(matched.model);
      }
    }
  }, [catalogMap, mode]);

  useEffect(() => {
    selectionRef.current = { modelId: model?.id || '', channelId: channel?.id || '' };
  }, [model, channel]);

  useEffect(() => {
    if (!currentCascadeList.length) {
      setBrand(undefined);
      setModel(undefined);
      setChannel(undefined);
      setHoveredBrand(undefined);
      setHoveredModel(undefined);
      return;
    }
    const pending = pendingModelKeyRef.current;
    if (pending && pending.mode === mode) {
      pendingModelKeyRef.current = null;
      const matched = findCatalogModelMatch(currentCascadeList, pending.modelKey);
      if (matched) {
        setBrand(matched.brand);
        setModel(matched.model);
        setChannel(matched.channel || defaultMediaChannel(matched.model));
        setHoveredBrand(matched.brand);
        setHoveredModel(matched.model);
        return;
      }
    }
    const previous = selectionRef.current;
    const preferredId = catalogDefaults[mode];
    let targetBrand = previous.modelId
      ? currentCascadeList.find((entry) => entry.models?.some((item) => item.id === previous.modelId))
      : undefined;
    let targetModel = targetBrand?.models?.find((item) => item.id === previous.modelId);
    if (!targetModel && preferredId) {
      targetBrand = currentCascadeList.find((entry) => entry.models?.some((item) => item.id === preferredId));
      targetModel = targetBrand?.models?.find((item) => item.id === preferredId);
    }
    if (!targetModel) {
      targetBrand = currentCascadeList[0];
      targetModel = targetBrand?.models?.[0];
    }
    const targetChannel = targetModel?.channels?.find((item) => item.id === previous.channelId && item.enabled !== false)
      || defaultMediaChannel(targetModel);
    setBrand(targetBrand);
    setModel(targetModel);
    setChannel(targetChannel);
    setHoveredBrand(targetBrand);
    setHoveredModel(targetModel);
  }, [currentCascadeList, mode, catalogDefaults]);

  // 图像参数：只消费模型契约实际存在的字段；n 是本地任务张数。
  const [imageOpMode, setImageOpMode] = useState('文生图');
  const [imageAspect, setImageAspect] = useState(undefined);
  const [imageRes, setImageRes] = useState(undefined);
  const [imageBatch, setImageBatch] = useState('1');
  const imageOptions = useMemo(() => imageParameterOptions(model, channel), [model, channel]);

  useEffect(() => {
    if (mode !== 'image') return;
    for (const [field, setter] of [
      ['aspectRatio', setImageAspect], ['resolution', setImageRes], ['n', setImageBatch],
    ]) {
      const domain = imageOptions[field];
      if (!domain || !domain.options.length) {
        setter(undefined);
        continue;
      }
      setter((value) => domain.options.some((option) => option.value === value) ? value : domain.defaultValue);
    }
  }, [mode, imageOptions]);

  // 视频参数：从活跃模型/渠道契约投影比例、分辨率、时长范围与生成方式
  const videoOptions = useMemo(() => videoParameterOptions(model, channel), [model, channel]);
  const [videoGenMode, setVideoGenMode] = useState('文生视频');
  const [videoAspect, setVideoAspect] = useState('16:9');
  const [videoRes, setVideoRes] = useState('720p');
  const [hasSound, setHasSound] = useState(true);
  const [duration, setDuration] = useState(undefined);

  useEffect(() => {
    if (mode !== 'video') return;
    setVideoAspect((prev) => (
      !videoOptions.aspectRatio.options.length || videoOptions.aspectRatio.options.some((o) => o.value === prev)
        ? prev
        : (videoOptions.aspectRatio.defaultValue || '16:9')
    ));
    setVideoRes((prev) => (
      !videoOptions.resolution.options.length || videoOptions.resolution.options.some((o) => o.value === prev)
        ? prev
        : (videoOptions.resolution.defaultValue || '720p')
    ));
    setDuration((prev) => (
      prev === undefined ? prev : normalizeVideoDuration(prev, videoOptions.duration)
    ));
  }, [mode, videoOptions]);

  const effectiveDuration = mode === 'video'
    ? normalizeVideoDuration(duration, videoOptions.duration)
    : duration;

  const params = mode === 'image'
    ? {
        ...(imageOptions.aspectRatio?.options.length ? { aspectRatio: imageAspect } : {}),
        ...(imageOptions.resolution?.options.length ? { resolution: imageRes } : {}),
        batch: imageBatch,
        operation: imageOpMode,
      }
    : {
        aspectRatio: videoAspect,
        resolution: videoRes,
        hasSound,
        ...(effectiveDuration != null ? { duration: effectiveDuration } : {}),
        genMode: videoGenMode,
      };

  const setModeSafe = useCallback((nextMode) => {
    if (pendingModelKeyRef.current && pendingModelKeyRef.current.mode !== nextMode) {
      pendingModelKeyRef.current = null;
    }
    setMode(nextMode);
  }, [setMode]);

  const setModelSafe = useCallback((nextModel) => {
    pendingModelKeyRef.current = null;
    setModel(nextModel);
  }, []);

  return {
    mode, setMode: setModeSafe,
    popoverEpoch, closePopovers,
    catalogMap,
    catalogLive,
    catalogStatus,
    catalogError,
    catalogDefaults,
    retryCatalog,
    currentCascadeList,
    brand, setBrand,
    model, setModel: setModelSafe,
    channel, setChannel,
    hoveredBrand, setHoveredBrand,
    hoveredModel, setHoveredModel,
    imageOpMode, setImageOpMode,
    imageAspect, setImageAspect,
    imageRes, setImageRes,
    imageBatch, setImageBatch,
    imageOptions,
    videoOptions,
    videoGenMode, setVideoGenMode,
    videoAspect, setVideoAspect,
    videoRes, setVideoRes,
    hasSound, setHasSound,
    duration: effectiveDuration, setDuration,
    selectPreferredModel,
    params,
  };
}

const formatDurationLabel = (val) => (val === -1 ? '自动' : `${val}s`);

const ChevronIcon = () => (
  <svg className="omx-chevron-icon" width="12" height="12" viewBox="0 0 16 16">
    <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const CheckIcon = ({ size = 14, stroke = 'var(--dsw-alias-state-success-primary)' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="2.5">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const DisclosureChevron = () => (
  <svg className="omx-cascade-disclosure" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

/** 模型级联触发器 + 三列级联面板（品牌 → 型号 → 版本渠道）。 */
export function MediaModelCascade({ config, open, onToggle, onPicked }) {
  const {
    currentCascadeList, brand, setBrand, model, setModel, channel, setChannel,
    hoveredBrand, setHoveredBrand, hoveredModel, setHoveredModel,
  } = config;
  const modelColRef = useRef(null);
  const versionColRef = useRef(null);
  const aimRef = useRef(null);
  if (!aimRef.current) aimRef.current = createCascadeAimController();

  useEffect(() => {
    if (!open) aimRef.current?.reset();
  }, [open]);

  useEffect(() => () => aimRef.current?.reset(), []);

  const pickChannel = useCallback((targetBrand, targetModel, targetChannel) => {
    aimRef.current?.reset();
    setBrand(targetBrand);
    setModel(targetModel);
    setChannel(targetChannel);
    if (typeof onPicked === 'function') {
      onPicked({ brand: targetBrand || null, model: targetModel || null, channel: targetChannel || null });
    }
  }, [onPicked, setBrand, setChannel, setModel]);

  const handleBrandHover = useCallback((targetBrand) => {
    const aim = aimRef.current;
    if (hoveredBrand?.brandId === targetBrand.brandId) {
      aim?.cancel('brand');
      return;
    }
    aim?.requestHover(
      'brand',
      targetBrand.brandId,
      modelColRef.current?.getBoundingClientRect() ?? null,
      () => {
        aim?.cancel('model');
        setHoveredBrand(targetBrand);
        setHoveredModel(targetBrand.models[0]);
      },
    );
  }, [hoveredBrand, setHoveredBrand, setHoveredModel]);

  const handleModelHover = useCallback((targetModel) => {
    const aim = aimRef.current;
    if (hoveredModel?.id === targetModel.id) {
      aim?.cancel('model');
      return;
    }
    aim?.requestHover(
      'model',
      targetModel.id,
      versionColRef.current?.getBoundingClientRect() ?? null,
      () => setHoveredModel(targetModel),
    );
  }, [hoveredModel, setHoveredModel]);

  return (
    <div className="omx-popover-anchor">
      <button // exempt-ui01: 模型级联选择触发器
        id="modelCascadeTriggerBtn"
        type="button"
        className={`omx-capsule-trigger ${open ? 'is-active' : ''}`}
        onClick={onToggle}
        title={model?.name || '选择模型'}
        aria-label={`模型：${model?.name || '选择模型'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <line x1="6" y1="20" x2="6" y2="10" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="18" y1="20" x2="18" y2="14" />
        </svg>
        <span className="omx-model-name-display">{model?.name || '选择模型'}</span>
        <ChevronIcon />
      </button>

      {open && (
        <div
          className="omx-popover-shell omx-cascade-panel"
          role="dialog"
          aria-label="模型级联选择"
          onMouseMove={(event) => aimRef.current?.recordPointer(event.clientX, event.clientY)}
          onMouseLeave={() => aimRef.current?.reset()}
        >
          <div className="omx-cascade-col omx-col-brand" onMouseEnter={() => aimRef.current?.cancel('model')}>
            {!currentCascadeList.length ? (
              <div role="status" style={{ padding: '12px 8px', color: 'var(--dsw-alias-label-secondary)' }}>
                <div>{config.catalogStatus?.[config.mode] === 'loading' ? '正在加载模型…' : (config.catalogError || '模型目录不可用')}</div>
                {config.catalogStatus?.[config.mode] !== 'loading' ? (
                  <button type="button" onClick={config.retryCatalog} style={{ marginTop: 8 }}>重试</button>
                ) : null}
              </div>
            ) : null}
            {currentCascadeList.map((b) => (
              <button // exempt-ui01: 品牌磁贴按钮
                key={b.brandId}
                type="button"
                className={`omx-brand-tile ${hoveredBrand?.brandId === b.brandId ? 'is-active' : ''}`}
                onMouseEnter={() => handleBrandHover(b)}
                onFocus={() => { aimRef.current?.reset(); setHoveredBrand(b); setHoveredModel(b.models[0]); }}
                onClick={() => pickChannel(b, b.models[0], defaultMediaChannel(b.models[0]))}
              >
                <span className="omx-brand-name">{b.brandName}</span>
                {brand?.brandId === b.brandId && <CheckIcon />}
                <DisclosureChevron />
              </button>
            ))}
          </div>

          <div
            ref={modelColRef}
            className="omx-cascade-col omx-col-model"
            onMouseEnter={() => aimRef.current?.cancel('brand')}
          >
            {(hoveredBrand?.models || []).map((m) => (
              <button // exempt-ui01: 型号卡片按钮
                key={m.id}
                type="button"
                className={`omx-model-card-tile ${hoveredModel?.id === m.id ? 'is-active' : ''}`}
                onMouseEnter={() => handleModelHover(m)}
                onFocus={() => { aimRef.current?.reset(); setHoveredModel(m); }}
                onClick={() => pickChannel(hoveredBrand, m, defaultMediaChannel(m))}
              >
                <div className="omx-model-card-head">
                  <span>{m.name}</span>
                  <span className="omx-cascade-indicators">
                    {model?.id === m.id && <CheckIcon />}
                    {Array.isArray(m.channels) && m.channels.length > 0 && <DisclosureChevron />}
                  </span>
                </div>
                <div className="omx-model-card-desc">{m.desc}</div>
              </button>
            ))}
          </div>

          <div
            ref={versionColRef}
            className="omx-cascade-col omx-col-version"
            onMouseEnter={() => aimRef.current?.cancel('model')}
          >
            <div className="omx-version-title">选择版本</div>
            {(hoveredModel?.channels || []).map((c) => (
              <button // exempt-ui01: 模型版本选择按钮
                type="button"
                aria-pressed={channel?.id === c.id}
                key={c.id}
                className={`omx-version-row ${channel?.id === c.id ? 'is-active' : ''}`}
                onClick={() => {
                  pickChannel(hoveredBrand, hoveredModel, c);
                  onToggle();
                }}
              >
                <div className="omx-version-info">
                  <span className="omx-version-name">{c.name}</span>
                  <span className="omx-version-pts">{c.price}</span>
                  {c.ratio && <span className="omx-version-badge">{c.ratio}</span>}
                  {c.discount && <span className="omx-version-badge">{c.discount}</span>}
                  {c.tag ? <span className="omx-version-tag">{c.tag}</span> : null}
                  {c.billing ? <span className="omx-version-tag">{c.billing}</span> : null}
                </div>
                {channel?.id === c.id && <CheckIcon size={15} stroke="var(--dsw-alias-label-primary)" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** 参数触发器 + 参数面板（生成模式 / 比例 / 清晰度 / 有声 / 时长 / 张数）。 */
export function MediaParamsPanel({ config, open, onToggle, showOpMode = true }) {
  const { mode } = config;
  const {
    imageOpMode, setImageOpMode, imageAspect, setImageAspect, imageRes, setImageRes, imageBatch, setImageBatch,
  } = config;
  const {
    videoGenMode, setVideoGenMode, videoAspect, setVideoAspect, videoRes, setVideoRes,
    hasSound, setHasSound, duration, setDuration,
  } = config;

  const imageSummaryParts = mode === 'image'
    ? [showOpMode ? imageOpMode : '', imageAspect, imageRes, imageBatch].filter((part) => part !== undefined && part !== null && part !== '')
    : [];
  const durationSummaryPart = duration != null ? [formatDurationLabel(duration)] : [];
  const parameterSummary = mode === 'image'
    ? imageSummaryParts.join(' / ')
    : (showOpMode
        ? [videoGenMode, videoAspect, videoRes, hasSound ? '有声' : '无声', ...durationSummaryPart].join(' / ')
        : [videoRes.toUpperCase(), videoAspect, ...durationSummaryPart, hasSound ? '有声' : '无声'].join(' / '));
  const parameterLabel = `配置模型参数：${parameterSummary}`;

  const imageOptions = config.imageOptions || imageParameterOptions(config.model, config.channel);
  const videoOptions = config.videoOptions || videoParameterOptions(config.model, config.channel);
  const IMAGE_RATIOS = imageOptions.aspectRatio.options.map(({ value, label }) => {
    const [width, height] = value.split(':').map(Number);
    const style = value === '3:2' || value === '2:3'
      ? { width: 20 * width / Math.max(width, height), height: 20 * height / Math.max(width, height) }
      : undefined;
    return { r: value, label, cls: `ratio-${value.replace(':', '-')}`, style };
  });
  const VIDEO_RATIOS = videoOptions.aspectRatio.options.map(({ value, rawVal, label }) => {
    const key = rawVal === 'auto' || value === '自适应' ? 'auto' : value.replace(':', '-');
    return { r: value, label, cls: `ratio-${key}` };
  });

  return (
    <div className="omx-popover-anchor">
      <button // exempt-ui01: 参数面板触发器
        id="paramSummaryTriggerBtn"
        type="button"
        className={`omx-capsule-trigger ${open ? 'is-active' : ''}`}
        onClick={onToggle}
        title={parameterLabel}
        aria-label={parameterLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span className="omx-param-compact-label" aria-hidden="true">参数</span>
        {mode === 'image' ? (
          <>
            {showOpMode && imageOpMode ? (
              <span>{imageOpMode}</span>
            ) : null}
            {imageSummaryParts.slice(showOpMode ? 1 : 0).map((part, index) => (
              <span key={`${part}-${index}`}>{part}</span>
            ))}
          </>
        ) : (
          <>
            {showOpMode && <span>{videoGenMode}</span>}
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="6" width="18" height="12" rx="2" />
            </svg>
            <span>{videoRes.toUpperCase()}</span>
            {duration != null && (
              <span className="omx-param-duration-label">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                <span>{formatDurationLabel(duration)}</span>
              </span>
            )}
          </>
        )}
        <ChevronIcon />
      </button>

      {open && (
        <div className="omx-popover-shell omx-params-panel" role="dialog" aria-label="模型参数配置">
          {mode === 'image' ? (
            <>
              {IMAGE_RATIOS.length >= 2 ? (
                <div className="omx-param-group">
                  <div className="omx-param-title">比例</div>
                  <div className="omx-ratio-grid">
                    {IMAGE_RATIOS.map((item) => (
                      <button // exempt-ui01: 图像比例选择按钮
                        type="button"
                        aria-pressed={imageAspect === item.r}
                        key={item.r}
                        className={`omx-ratio-card ${imageAspect === item.r ? 'is-active' : ''}`}
                        onClick={() => setImageAspect(item.r)}
                      >
                        <span className="omx-ratio-wire-box">
                          <span className={`omx-ratio-wire ${item.cls}`} style={item.style} />
                        </span>
                        <span className="omx-ratio-label">{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {(imageOptions.resolution.options.length >= 2 || imageOptions.n.options.length >= 2) ? (
                <div className="omx-clarity-sound-row">
                  {imageOptions.resolution.options.length >= 2 ? (
                    <div className="omx-param-subcol omx-subcol-clarity">
                      <div className="omx-param-title">清晰度</div>
                      <div className="omx-mode-track">
                        {imageOptions.resolution.options.map(({ value: res, label }) => (
                          <button // exempt-ui01: 图像清晰度按钮
                            key={res}
                            type="button"
                            className={`omx-mode-pill ${imageRes === res ? 'is-active' : ''}`}
                            onClick={() => setImageRes(res)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {imageOptions.n.options.length >= 2 ? (
                    <div className="omx-param-subcol omx-subcol-sound">
                      <div className="omx-param-title">张数</div>
                      <div className="omx-mode-track">
                        {imageOptions.n.options.map(({ value: cnt }) => (
                          <button // exempt-ui01: 生成张数按钮
                            key={cnt}
                            type="button"
                            className={`omx-mode-pill ${imageBatch === cnt ? 'is-active' : ''}`}
                            onClick={() => setImageBatch(cnt)}
                          >
                            {cnt}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : (
            <>
              {showOpMode && videoOptions.operations.length >= 2 && (
                <div className="omx-param-group">
                  <div className="omx-param-title">生成方式</div>
                  <div className="omx-mode-track">
                    {videoOptions.operations.map((m) => (
                      <button // exempt-ui01: 视频生成模式按钮
                        key={m}
                        type="button"
                        className={`omx-mode-pill ${videoGenMode === m ? 'is-active' : ''}`}
                        onClick={() => setVideoGenMode(m)}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {VIDEO_RATIOS.length >= 2 && (
                <div className="omx-param-group">
                  <div className="omx-param-title">比例</div>
                  <div className="omx-ratio-grid">
                    {VIDEO_RATIOS.map((item) => (
                      <button // exempt-ui01: 视频比例选择按钮
                        type="button"
                        aria-pressed={videoAspect === item.r}
                        key={item.r}
                        className={`omx-ratio-card ${videoAspect === item.r ? 'is-active' : ''}`}
                        onClick={() => setVideoAspect(item.r)}
                      >
                        <span className="omx-ratio-wire-box">
                          <span className={`omx-ratio-wire ${item.cls}`} />
                        </span>
                        <span className="omx-ratio-label">{item.label || item.r}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="omx-clarity-sound-row">
                {videoOptions.resolution.options.length >= 2 && (
                  <div className="omx-param-subcol omx-subcol-clarity">
                    <div className="omx-param-title">清晰度</div>
                    <div className="omx-mode-track">
                      {videoOptions.resolution.options.map(({ value: res, label }) => (
                        <button // exempt-ui01: 视频清晰度按钮
                          key={res}
                          type="button"
                          className={`omx-mode-pill ${videoRes === res ? 'is-active' : ''}`}
                          onClick={() => setVideoRes(res)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="omx-param-subcol omx-subcol-sound">
                  <div className="omx-param-title">声音</div>
                  <div className="omx-mode-track">
                    <button // exempt-ui01: 有声开启按钮
                      type="button"
                      className={`omx-mode-pill ${hasSound ? 'is-active' : ''}`}
                      onClick={() => setHasSound(true)}
                    >
                      <span className="omx-inline-flex-center">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                        </svg>
                        <span>有声</span>
                      </span>
                    </button>
                    <button // exempt-ui01: 无声开启按钮
                      type="button"
                      className={`omx-mode-pill ${!hasSound ? 'is-active' : ''}`}
                      onClick={() => setHasSound(false)}
                    >
                      <span className="omx-inline-flex-center">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                          <line x1="23" y1="9" x2="17" y2="15" />
                          <line x1="17" y1="9" x2="23" y2="15" />
                        </svg>
                        <span>无声</span>
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              {!(Array.isArray(videoOptions.duration.options) && videoOptions.duration.options.length === 0) && (
                <div className="omx-param-group">
                  <div className="omx-duration-header">
                    <span className="omx-param-title">时长</span>
                    {videoOptions.duration.allowAuto && !Array.isArray(videoOptions.duration.options) ? (
                      <button // exempt-ui01: 视频自适应时长开关
                        type="button"
                        aria-pressed={duration === -1}
                        className={`omx-mode-pill ${duration === -1 ? 'is-active' : ''}`}
                        onClick={() => setDuration(
                          duration === -1
                            ? (videoOptions.duration.defaultValue > 0 ? videoOptions.duration.defaultValue : videoOptions.duration.min)
                            : -1,
                        )}
                      >
                        自动
                      </button>
                    ) : null}
                    <span className="omx-duration-val-text">{formatDurationLabel(duration)}</span>
                  </div>
                  {Array.isArray(videoOptions.duration.options) && videoOptions.duration.options.length > 1 ? (
                    <div className="omx-mode-track">
                      {videoOptions.duration.options.map((opt) => (
                        <button // exempt-ui01: 视频离散时长按钮
                          key={opt}
                          type="button"
                          aria-pressed={duration === opt}
                          className={`omx-mode-pill ${duration === opt ? 'is-active' : ''}`}
                          onClick={() => setDuration(opt)}
                        >
                          {formatDurationLabel(opt)}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <>
                      <input // exempt-ui01: 视频时长原生滑块
                        type="range"
                        min={String(videoOptions.duration.min)}
                        max={String(videoOptions.duration.max)}
                        step={String(videoOptions.duration.step)}
                        value={duration === -1
                          ? (videoOptions.duration.defaultValue > 0 ? videoOptions.duration.defaultValue : videoOptions.duration.min)
                          : duration}
                        onChange={(e) => setDuration(Number(e.target.value))}
                        className="omx-duration-range-input"
                      />
                      <div className="omx-duration-limits">
                        <span>{videoOptions.duration.min}s</span>
                        <span>{videoOptions.duration.max}s</span>
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 模型与参数两个按钮的合成控件：单行流不折行（模型 ｜ 参数）。
 *
 * 生成方式（图像/视频）默认不渲染：输入框下方的两条快捷方式明确是视频，
 * 显示一个必然为「视频生成」的切换器只会增加噪声；媒体面板仍按原样显示它。
 *
 * 模型回执（`.omx-media-config-summary`）默认**不渲染**：媒体面板原本没有这个节点，
 * 抽共享时不得给它新增可见节点；只有输入框下方的快捷方式消费方显式要它。
 *
 * @param {{
 *   config: object,
 *   showModeSwitch?: boolean,
 *   showModelSummary?: boolean,
 *   compact?: boolean, // 输入框使用可滚动、自适应参数布局；默认面板不启用
 *   onModelChange?: (selection: object) => void,
 * }} props
 */
export function MediaConfigControls({ config, showModeSwitch = true, showModelSummary = false, compact = false, showOpMode = true, onModelChange }) {
  const [activePopover, setActivePopover] = useState(null);
  const containerRef = useRef(null);

  // 调用方（媒体面板的一键填入）切换模式时同步收起浮层，浮层状态仍由本组件独占。
  const popoverEpoch = config && config.popoverEpoch;
  useEffect(() => {
    if (popoverEpoch === undefined) return;
    setActivePopover(null);
  }, [popoverEpoch]);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setActivePopover(null);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      const panel = containerRef.current?.querySelector('[role="dialog"], [role="menu"]');
      if (!panel) return;
      event.preventDefault();
      event.stopPropagation();
      panel.parentElement?.querySelector('button')?.focus();
      setActivePopover(null);
    };
    window.addEventListener('pointerdown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handleTogglePopover = (name) => {
    setActivePopover((prev) => (prev === name ? null : name));
  };

  const handleModelPicked = useCallback((selection) => {
    if (typeof onModelChange === 'function') onModelChange(selection);
  }, [onModelChange]);

  const { mode, setMode, model, channel } = config;

  return (
    <div className={`omx-media-config-controls${compact ? ' omx-media-config-controls--compact' : ''}`} ref={containerRef}>
      {showModeSwitch && (
        <div className="omx-popover-anchor">
          <button // exempt-ui01: 生成方式切换触发器
            id="opModeTriggerBtn"
            type="button"
            className={`omx-capsule-trigger ${activePopover === 'opMode' ? 'is-active' : ''}`}
            onClick={() => handleTogglePopover('opMode')}
            title="切换生成方式"
          >
            {mode === 'image' ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polygon points="23 7 16 12 23 17 23 7" />
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
              </svg>
            )}
            <span>{mode === 'image' ? '图像生成' : '视频生成'}</span>
            <ChevronIcon />
          </button>

          {activePopover === 'opMode' && (
            <div className="omx-popover-shell omx-op-mode-popover" role="menu">
              <button // exempt-ui01: 图像模式选项
                type="button"
                className={`omx-menu-row ${mode === 'image' ? 'is-selected' : ''}`}
                onClick={() => { setMode('image'); setActivePopover(null); }}
              >
                <span>图像生成</span>
              </button>
              <button // exempt-ui01: 视频模式选项
                type="button"
                className={`omx-menu-row ${mode === 'video' ? 'is-selected' : ''}`}
                onClick={() => { setMode('video'); setActivePopover(null); }}
              >
                <span>视频生成</span>
              </button>
            </div>
          )}
        </div>
      )}

      <MediaModelCascade
        config={config}
        open={activePopover === 'modelCascade'}
        onToggle={() => handleTogglePopover('modelCascade')}
        onPicked={handleModelPicked}
      />

      <div className="omx-capsule-divider" />

      <MediaParamsPanel
        config={config}
        open={activePopover === 'params'}
        onToggle={() => handleTogglePopover('params')}
        showOpMode={showOpMode}
      />

      {/* 当前模型与版本在快捷方式里是对外唯一的可读回执（免去打开面板确认）；
          媒体面板不渲染它，保持抽取前的零新增节点。 */}
      {showModelSummary ? (
        <span className="omx-media-config-summary" data-omx-media-config-summary="true">
          {model?.name || '选择模型'}{channel?.name ? ` (${channel.name})` : ''}
        </span>
      ) : null}
    </div>
  );
}

export default MediaConfigControls;
