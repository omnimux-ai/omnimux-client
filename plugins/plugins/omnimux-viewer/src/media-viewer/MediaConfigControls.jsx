import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createCascadeAimController } from './cascadeMenuAim.js';
import {
  formatImageQualityLabel,
  getAspectRatioCssBox,
} from '@omnimux/client-shared/model-contracts';
import {
  defaultMediaChannel,
  formatModelCapabilityDesc,
  imageParameterOptions,
  normalizeVideoDuration,
  parseCatalogToCascade,
  reconcileVideoParamsForChange,
  videoParameterOptions,
} from './MediaViewerComposerData.js';
import { findCatalogModelMatch } from './prompt-catalog-model.js';

const VIDEO_OP_LABEL_TO_ID = Object.freeze({
  文生视频: 'text_to_video',
  首帧: 'first_frame',
  首尾帧: 'first_last_frame',
  全能参考: 'video_multi_ref',
  视频编辑: 'video_edit',
  编辑: 'video_edit',
});

function formatAspectLabel(value, fallbackLabel) {
  if (fallbackLabel) return fallbackLabel;
  return value === 'auto' || value === 'adaptive' ? '自适应' : String(value ?? '');
}

function shouldUseChoiceTileGrid(options) {
  if (!Array.isArray(options)) return false;
  if (options.length >= 5) return true;
  return options.some((opt) => Array.from(String(opt?.label ?? '')).length > 4);
}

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
          image: imageRows.length ? parseCatalogToCascade(imageRows, 'image') : [],
          video: videoRows.length ? parseCatalogToCascade(videoRows, 'video') : [],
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

  // 图像参数：按契约投影核心精选字段；batch 是本地任务张数。
  const [imageOperationId, setImageOperationId] = useState(undefined);
  const [imageOpMode, setImageOpMode] = useState('文生图');
  const [imageAspect, setImageAspect] = useState(undefined);
  const [imageRes, setImageRes] = useState(undefined);
  const [imageQuality, setImageQuality] = useState(undefined);
  const [imageBackground, setImageBackground] = useState(undefined);
  const [imageOutputFormat, setImageOutputFormat] = useState(undefined);
  const [imageBatch, setImageBatch] = useState('1');
  const imageOptions = useMemo(
    () => imageParameterOptions(model, channel, imageOperationId),
    [model, channel, imageOperationId],
  );

  useEffect(() => {
    if (mode !== 'image') return;
    for (const [field, setter] of [
      ['aspectRatio', setImageAspect],
      ['resolution', setImageRes],
      ['quality', setImageQuality],
      ['background', setImageBackground],
      ['outputFormat', setImageOutputFormat],
      ['n', setImageBatch],
    ]) {
      const domain = imageOptions[field];
      if (!domain || !domain.options.length) {
        setter(undefined);
        continue;
      }
      setter((value) => domain.options.some((option) => option.value === value) ? value : domain.defaultValue);
    }
  }, [mode, imageOptions]);

  // 视频参数：严格从模型/操作/线路契约（含分组 effectiveOperations）投影，零假兜底。
  const [videoGenMode, setVideoGenMode] = useState('文生视频');
  const [videoAspect, setVideoAspect] = useState(undefined);
  const [videoRes, setVideoRes] = useState(undefined);
  const [hasSound, setHasSound] = useState(undefined);
  const [duration, setDuration] = useState(undefined);
  const [videoOutputFormat, setVideoOutputFormat] = useState(undefined);
  const videoOperationId = VIDEO_OP_LABEL_TO_ID[videoGenMode] ?? undefined;

  const videoDraftParams = useMemo(() => ({
    ...(videoAspect ? { aspectRatio: videoAspect } : {}),
    ...(videoRes ? { resolution: videoRes } : {}),
    ...(typeof hasSound === 'boolean' ? { sound: hasSound } : {}),
    ...(duration != null ? { duration } : {}),
    ...(videoOutputFormat ? { outputFormat: videoOutputFormat } : {}),
  }), [videoAspect, videoRes, hasSound, duration, videoOutputFormat]);

  const videoOptions = useMemo(
    () => videoParameterOptions(model, channel, videoOperationId, videoDraftParams),
    [model, channel, videoOperationId, videoDraftParams],
  );

  useEffect(() => {
    if (mode !== 'video') return;
    const variantParams = videoOptions.isGrouped
      && videoOptions.effectiveVariant?.parameters
      && typeof videoOptions.effectiveVariant.parameters === 'object'
      ? videoOptions.effectiveVariant.parameters
      : null;

    for (const [field, setter] of [
      ['aspectRatio', setVideoAspect],
      ['resolution', setVideoRes],
      ['outputFormat', setVideoOutputFormat],
    ]) {
      const domain = videoOptions[field];
      if (!domain || !domain.options.length) {
        setter(undefined);
        continue;
      }
      if (variantParams) {
        if (!Object.prototype.hasOwnProperty.call(variantParams, field)) {
          setter(undefined);
          continue;
        }
        const vDef = variantParams[field];
        const vOpts = Array.isArray(vDef?.options)
          ? vDef.options.map((opt) => String(opt && typeof opt === 'object' ? opt.value : opt))
          : [];
        if (vOpts.length === 0) {
          setter(undefined);
          continue;
        }
        const vDefault = vDef?.defaultValue !== undefined && vDef?.defaultValue !== null
          ? String(vDef.defaultValue)
          : vOpts[0];
        setter((prev) => (prev !== undefined && vOpts.includes(prev) ? prev : vDefault));
        continue;
      }
      setter((prev) => domain.options.some((o) => o.value === prev) ? prev : domain.defaultValue);
    }

    if (variantParams) {
      if (!Object.prototype.hasOwnProperty.call(variantParams, 'sound')) {
        setHasSound(undefined);
      } else {
        const sDef = variantParams.sound;
        const sOpts = Array.isArray(sDef?.options)
          ? sDef.options.map((opt) => (opt && typeof opt === 'object' ? opt.value : opt))
          : [];
        if (sDef?.supported === true || (sOpts.includes(true) && sOpts.includes(false))) {
          setHasSound((prev) => (typeof prev === 'boolean' ? prev : (typeof sDef?.defaultValue === 'boolean' ? sDef.defaultValue : false)));
        } else if (sDef?.supported === false && typeof sDef?.fixed === 'boolean') {
          setHasSound(sDef.fixed);
        } else if (sOpts.length === 1 && typeof sOpts[0] === 'boolean') {
          setHasSound(sOpts[0]);
        } else if (typeof sDef?.defaultValue === 'boolean') {
          setHasSound(sDef.defaultValue);
        } else {
          setHasSound(undefined);
        }
      }
    } else {
      const soundDomain = videoOptions.sound || { supported: false };
      if (soundDomain.supported === true) {
        setHasSound((prev) => (typeof prev === 'boolean' ? prev : (soundDomain.defaultValue ?? false)));
      } else if (typeof soundDomain.fixed === 'boolean') {
        setHasSound(soundDomain.fixed);
      } else {
        setHasSound(undefined);
      }
    }

    if (variantParams && !Object.prototype.hasOwnProperty.call(variantParams, 'duration')) {
      setDuration(undefined);
    } else if (!videoOptions.duration || videoOptions.duration.declared === false) {
      setDuration(undefined);
    } else {
      setDuration((prev) => normalizeVideoDuration(prev, videoOptions.duration));
    }
  }, [mode, videoOptions]);

  const updateVideoParam = useCallback((key, value) => {
    const candidate = {
      ...(videoAspect ? { aspectRatio: videoAspect } : {}),
      ...(videoRes ? { resolution: videoRes } : {}),
      ...(typeof hasSound === 'boolean' ? { sound: hasSound } : {}),
      ...(duration != null ? { duration } : {}),
      ...(videoOutputFormat ? { outputFormat: videoOutputFormat } : {}),
      [key]: value,
    };
    const { variant, reconciledParams } = reconcileVideoParamsForChange(
      channel,
      videoOptions.operationId ?? videoOperationId,
      candidate,
      key,
    );
    if (variant) {
      setVideoAspect(reconciledParams.aspectRatio);
      setVideoRes(reconciledParams.resolution);
      setVideoOutputFormat(reconciledParams.outputFormat);
      setHasSound(typeof reconciledParams.sound === 'boolean' ? reconciledParams.sound : undefined);
      setDuration(reconciledParams.duration !== undefined ? reconciledParams.duration : undefined);
      return;
    }
    if (key === 'aspectRatio') setVideoAspect(value);
    else if (key === 'resolution') setVideoRes(value);
    else if (key === 'sound') setHasSound(value);
    else if (key === 'duration') setDuration(value);
    else if (key === 'outputFormat') setVideoOutputFormat(value);
  }, [channel, videoOptions.operationId, videoOperationId, videoAspect, videoRes, hasSound, duration, videoOutputFormat]);

  const setVideoAspectParam = useCallback((val) => updateVideoParam('aspectRatio', val), [updateVideoParam]);
  const setVideoResParam = useCallback((val) => updateVideoParam('resolution', val), [updateVideoParam]);
  const setHasSoundParam = useCallback((val) => updateVideoParam('sound', val), [updateVideoParam]);
  const setDurationParam = useCallback((val) => updateVideoParam('duration', val), [updateVideoParam]);
  const setVideoOutputFormatParam = useCallback((val) => updateVideoParam('outputFormat', val), [updateVideoParam]);

  const effectiveDuration = mode === 'video' && videoOptions.duration?.declared !== false
    ? normalizeVideoDuration(duration, videoOptions.duration)
    : undefined;

  const activeVideoVariantParams = mode === 'video'
    && videoOptions.isGrouped
    && videoOptions.effectiveVariant?.parameters
    && typeof videoOptions.effectiveVariant.parameters === 'object'
    ? videoOptions.effectiveVariant.parameters
    : null;
  const allowVideoField = (field) => !activeVideoVariantParams || Object.prototype.hasOwnProperty.call(activeVideoVariantParams, field);

  const params = mode === 'image'
    ? {
        ...(imageOptions.aspectRatio?.options.length && imageAspect ? { aspectRatio: imageAspect } : {}),
        ...(imageOptions.resolution?.options.length && imageRes ? { resolution: imageRes } : {}),
        ...(imageOptions.quality?.options.length && imageQuality ? { quality: imageQuality } : {}),
        ...(imageOptions.background?.options.length && imageBackground ? { background: imageBackground } : {}),
        ...(imageOptions.outputFormat?.options.length && imageOutputFormat ? { outputFormat: imageOutputFormat } : {}),
        batch: imageBatch,
        operation: imageOpMode,
      }
    : {
        ...(allowVideoField('aspectRatio') && videoOptions.aspectRatio?.options.length && videoAspect ? { aspectRatio: videoAspect } : {}),
        ...(allowVideoField('resolution') && videoOptions.resolution?.options.length && videoRes ? { resolution: videoRes } : {}),
        ...(allowVideoField('sound') && typeof hasSound === 'boolean' ? { hasSound } : {}),
        ...(allowVideoField('duration') && effectiveDuration != null ? { duration: effectiveDuration } : {}),
        ...(allowVideoField('outputFormat') && videoOptions.outputFormat?.options.length && videoOutputFormat ? { outputFormat: videoOutputFormat } : {}),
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
    imageOperationId, setImageOperationId,
    imageOpMode, setImageOpMode,
    imageAspect, setImageAspect,
    imageRes, setImageRes,
    imageQuality, setImageQuality,
    imageBackground, setImageBackground,
    imageOutputFormat, setImageOutputFormat,
    imageBatch, setImageBatch,
    imageOptions,
    videoOptions,
    videoGenMode, setVideoGenMode,
    videoAspect, setVideoAspect: setVideoAspectParam,
    videoRes, setVideoRes: setVideoResParam,
    hasSound, setHasSound: setHasSoundParam,
    duration: effectiveDuration, setDuration: setDurationParam,
    videoOutputFormat, setVideoOutputFormat: setVideoOutputFormatParam,
    updateVideoParam,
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
            {(hoveredBrand?.models || []).map((m) => {
              const isSelectedModel = m.id === model?.id;
              const effectiveChannel = (isSelectedModel && channel) ? channel : defaultMediaChannel(m);
              const cardDesc = formatModelCapabilityDesc({
                kind: config.mode,
                model: m,
                channel: effectiveChannel,
                operationId: isSelectedModel
                  ? (config.mode === 'video' ? config.videoOptions?.operationId : config.imageOperationId)
                  : undefined,
              }) || m.desc;
              return (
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
                  {cardDesc ? <div className="omx-model-card-desc">{cardDesc}</div> : null}
                </button>
              );
            })}
          </div>

          <div
            ref={versionColRef}
            className="omx-cascade-col omx-col-version"
            onMouseEnter={() => aimRef.current?.cancel('model')}
          >
            <div className="omx-version-title">选择版本</div>
            {(hoveredModel?.channels || []).map((c) => {
              const accessibleLabel = c.fullName
                ? [c.fullName, c.price, c.ratio, c.discount, c.billing, c.tag].filter(Boolean).join('，')
                : undefined;
              return (
                <button // exempt-ui01: 模型版本选择按钮
                  type="button"
                  aria-pressed={channel?.id === c.id}
                  aria-label={accessibleLabel}
                  key={c.id}
                  className={`omx-version-row ${channel?.id === c.id ? 'is-active' : ''}`}
                  onClick={() => {
                    pickChannel(hoveredBrand, hoveredModel, c);
                    onToggle();
                  }}
                >
                  <div className="omx-version-info">
                    <div
                      className="omx-version-name"
                      title={c.fullName || undefined}
                    >{c.name}</div>
                    <div className="omx-version-meta">
                      <span className="omx-version-pts">{c.price}</span>
                      {c.ratio && <span className="omx-version-badge">{c.ratio}</span>}
                      {c.discount && <span className="omx-version-badge">{c.discount}</span>}
                      {c.billing ? <span className="omx-version-tag">{c.billing}</span> : null}
                      {c.tag ? <span className="omx-version-tag">{c.tag}</span> : null}
                    </div>
                  </div>
                  {channel?.id === c.id && <CheckIcon size={15} stroke="var(--dsw-alias-label-primary)" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** 参数触发器 + 参数面板（生成模式 / 比例 / 清晰度 / 有声 / 时长 / 张数）。 */
export function MediaParamsPanel({ config, open, onToggle, showOpMode = true, referenceDurationAlignment = null }) {
  const { mode } = config;
  const {
    imageOpMode,
    imageAspect, setImageAspect,
    imageRes, setImageRes,
    imageQuality, setImageQuality,
    imageBackground, setImageBackground,
    imageOutputFormat, setImageOutputFormat,
    imageBatch, setImageBatch,
  } = config;
  const {
    videoGenMode, setVideoGenMode,
    videoAspect, setVideoAspect,
    videoRes, setVideoRes,
    hasSound, setHasSound,
    duration, setDuration,
    videoOutputFormat, setVideoOutputFormat,
  } = config;

  const imageOptions = config.imageOptions || imageParameterOptions(config.model, config.channel, config.imageOperationId);
  const videoOptions = config.videoOptions || videoParameterOptions(config.model, config.channel);

  const imageAspectLabel = imageAspect
    ? formatAspectLabel(imageAspect, imageOptions.aspectRatio?.options?.find((o) => o.value === imageAspect)?.label)
    : undefined;
  const imageQualitySummary = imageQuality
    ? formatImageQualityLabel(imageQuality, imageOptions.quality?.options?.find((o) => o.value === imageQuality)?.label, 'summary')
    : undefined;
  const imageBgSummary = imageBackground === 'transparent' ? '透明背景' : undefined;
  const imageFormatSummary = imageOptions.outputFormat?.options?.length >= 2 && imageOutputFormat
    ? imageOutputFormat.toUpperCase()
    : undefined;

  const imageSummaryParts = mode === 'image'
    ? [
        showOpMode ? imageOpMode : '',
        imageAspectLabel,
        imageRes,
        imageQualitySummary,
        imageBgSummary,
        imageFormatSummary,
        imageBatch,
      ].filter((part) => part !== undefined && part !== null && part !== '')
    : [];

  const videoAspectLabel = videoAspect
    ? formatAspectLabel(videoAspect, videoOptions.aspectRatio?.options?.find((o) => o.value === videoAspect)?.label)
    : undefined;
  const soundSupported = videoOptions.sound?.supported === true;
  const soundSummaryPart = soundSupported && typeof hasSound === 'boolean' ? [hasSound ? '有声' : '无声'] : [];
  const videoFormatSummaryPart = videoOptions.outputFormat?.options?.length >= 2 && videoOutputFormat
    ? [videoOutputFormat.toUpperCase()]
    : [];
  const durationSummaryPart = duration != null ? [formatDurationLabel(duration)] : [];
  const videoSummaryParts = mode === 'video'
    ? (showOpMode
        ? [videoGenMode, videoAspectLabel, videoRes?.toUpperCase(), ...soundSummaryPart, ...videoFormatSummaryPart, ...durationSummaryPart]
        : [videoRes?.toUpperCase(), videoAspectLabel, ...durationSummaryPart, ...soundSummaryPart, ...videoFormatSummaryPart]
      ).filter((part) => part !== undefined && part !== null && part !== '')
    : [];

  const parameterSummary = (mode === 'image' ? imageSummaryParts : videoSummaryParts).join(' / ');
  const parameterLabel = `配置模型参数：${parameterSummary || '默认'}`;

  const toRatioCards = (options) => (options || []).map(({ value, rawVal, label }) => {
    const token = rawVal ?? value;
    const isAuto = token === 'auto' || token === 'adaptive';
    const key = isAuto ? 'auto' : String(token).replace(':', '-');
    const box = getAspectRatioCssBox(token, 20);
    return {
      r: value,
      rawVal: token,
      label: formatAspectLabel(token, label),
      cls: `ratio-${key}`,
      style: {
        width: `${box.width}px`,
        height: `${box.height}px`,
        borderStyle: box.isDashed ? 'dashed' : 'solid',
      },
    };
  });

  const IMAGE_RATIOS = toRatioCards(imageOptions.aspectRatio?.options);
  const VIDEO_RATIOS = toRatioCards(videoOptions.aspectRatio?.options);
  const imageQualityOptions = imageOptions.quality?.options || [];
  const useQualityTiles = shouldUseChoiceTileGrid(imageQualityOptions);
  const hasImageRes = (imageOptions.resolution?.options?.length ?? 0) >= 1;
  const hasImageQuality = imageQualityOptions.length >= 1;
  const hasImageBg = (imageOptions.background?.options?.length ?? 0) >= 2;
  const hasImageFormat = (imageOptions.outputFormat?.options?.length ?? 0) >= 2;
  const hasImageBatch = (imageOptions.n?.options?.length ?? 0) >= 2;
  const hasVideoRes = (videoOptions.resolution?.options?.length ?? 0) >= 1;
  const hasVideoFormat = (videoOptions.outputFormat?.options?.length ?? 0) >= 2;
  const hasVideoDuration = Boolean(
    videoOptions.duration
    && videoOptions.duration.declared !== false
    && !(Array.isArray(videoOptions.duration.options) && videoOptions.duration.options.length === 0),
  );
  const isSingleDuration = Array.isArray(videoOptions.duration?.options) && videoOptions.duration.options.length === 1;
  const useDiscreteDuration = Array.isArray(videoOptions.duration?.options) && videoOptions.duration.options.length > 0;
  const hasAnyVideoControl = (showOpMode && videoOptions.operations.length >= 2)
    || VIDEO_RATIOS.length > 0
    || hasVideoRes
    || soundSupported
    || hasVideoDuration
    || hasVideoFormat;

  const renderEnumTrack = (options, selectedValue, onSelect, readOnlyTitle, ariaLabel) => {
    const readOnly = options.length === 1;
    return (
      <div className="omx-mode-track" role={readOnly ? undefined : 'radiogroup'} aria-label={readOnly ? undefined : ariaLabel}>
        {options.map(({ value, label }) => {
          const isActive = selectedValue === value;
          return (
            <button // exempt-ui01: 参数分段选择按钮
              key={value}
              type="button"
              role={readOnly ? undefined : 'radio'}
              aria-checked={readOnly ? undefined : isActive}
              aria-disabled={readOnly ? 'true' : undefined}
              disabled={readOnly}
              title={readOnly ? readOnlyTitle : undefined}
              className={`omx-mode-pill ${isActive ? 'is-active' : ''}${readOnly ? ' is-readonly' : ''}`}
              onClick={() => { if (!readOnly) onSelect(value); }}
            >
              {label}
            </button>
          );
        })}
      </div>
    );
  };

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
            {videoRes ? (
              <>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="6" width="18" height="12" rx="2" />
                </svg>
                <span>{videoRes.toUpperCase()}</span>
              </>
            ) : (videoAspectLabel ? <span>{videoAspectLabel}</span> : null)}
            {duration != null && (
              <span className="omx-param-duration-label">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                <span>{formatDurationLabel(duration)}</span>
              </span>
            )}
            {!videoRes && !videoAspectLabel && duration == null ? <span>参数</span> : null}
          </>
        )}
        <ChevronIcon />
      </button>

      {open && (
        <div className="omx-popover-shell omx-params-panel" role="dialog" aria-label="模型参数配置">
          {mode === 'image' ? (
            <>
              {IMAGE_RATIOS.length > 0 ? (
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

              {(hasImageRes || (hasImageQuality && !useQualityTiles)) ? (
                <div className="omx-clarity-sound-row">
                  {hasImageRes ? (
                    <div className="omx-param-subcol omx-subcol-clarity">
                      <div className="omx-param-title">清晰度</div>
                      {renderEnumTrack(
                        imageOptions.resolution.options,
                        imageRes,
                        setImageRes,
                        '当前线路仅支持此清晰度',
                        '清晰度',
                      )}
                    </div>
                  ) : null}

                  {hasImageQuality && !useQualityTiles ? (
                    <div className="omx-param-subcol omx-subcol-quality">
                      <div className="omx-param-title">质量</div>
                      {renderEnumTrack(
                        imageQualityOptions,
                        imageQuality,
                        setImageQuality,
                        '当前线路仅支持此质量',
                        '质量',
                      )}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {hasImageQuality && useQualityTiles ? (
                <div className="omx-param-group omx-subcol-quality">
                  <div className="omx-param-title">质量</div>
                  <div className="omx-choice-tile-grid" role={imageQualityOptions.length === 1 ? undefined : 'radiogroup'} aria-label={imageQualityOptions.length === 1 ? undefined : '质量'}>
                    {imageQualityOptions.map(({ value, label }) => {
                      const readOnly = imageQualityOptions.length === 1;
                      return (
                        <button // exempt-ui01: 图像质量磁贴按钮
                          key={value}
                          type="button"
                          role={readOnly ? undefined : 'radio'}
                          aria-checked={readOnly ? undefined : imageQuality === value}
                          aria-disabled={readOnly ? 'true' : undefined}
                          disabled={readOnly}
                          title={readOnly ? '当前线路仅支持此质量' : undefined}
                          className={`omx-choice-tile ${imageQuality === value ? 'is-active' : ''}${readOnly ? ' is-readonly' : ''}`}
                          onClick={() => { if (!readOnly) setImageQuality(value); }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {(hasImageBg || hasImageFormat || hasImageBatch) ? (
                <div className="omx-clarity-sound-row omx-clarity-sound-row--wrap">
                  {hasImageBg ? (
                    <div className="omx-param-subcol omx-subcol-background">
                      <div className="omx-param-title">背景</div>
                      {renderEnumTrack(
                        imageOptions.background.options,
                        imageBackground,
                        setImageBackground,
                        '当前线路仅支持此背景',
                        '背景',
                      )}
                    </div>
                  ) : null}

                  {hasImageFormat ? (
                    <div className="omx-param-subcol omx-subcol-format">
                      <div className="omx-param-title">输出格式</div>
                      {renderEnumTrack(
                        imageOptions.outputFormat.options,
                        imageOutputFormat,
                        setImageOutputFormat,
                        '当前线路仅支持此输出格式',
                        '输出格式',
                      )}
                    </div>
                  ) : null}

                  {hasImageBatch ? (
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

              {VIDEO_RATIOS.length > 0 && (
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
                          <span className={`omx-ratio-wire ${item.cls}`} style={item.style} />
                        </span>
                        <span className="omx-ratio-label">{item.label || item.r}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(hasVideoRes || soundSupported) ? (
                <div className="omx-clarity-sound-row">
                  {hasVideoRes ? (
                    <div className="omx-param-subcol omx-subcol-clarity">
                      <div className="omx-param-title">清晰度</div>
                      {renderEnumTrack(
                        videoOptions.resolution.options,
                        videoRes,
                        setVideoRes,
                        '当前线路仅支持此清晰度',
                        '清晰度',
                      )}
                    </div>
                  ) : null}

                  {soundSupported ? (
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
                  ) : null}
                </div>
              ) : null}

              {hasVideoFormat ? (
                <div className="omx-param-group omx-subcol-format">
                  <div className="omx-param-title">输出格式</div>
                  {renderEnumTrack(
                    videoOptions.outputFormat.options,
                    videoOutputFormat,
                    setVideoOutputFormat,
                    '当前线路仅支持此输出格式',
                    '输出格式',
                  )}
                </div>
              ) : null}

              {hasVideoDuration && (
                <div className="omx-param-group">
                  <div className="omx-duration-header">
                    <div className="omx-duration-header-left">
                      <span className="omx-param-title">时长</span>
                      {videoOptions.duration.allowAuto && !Array.isArray(videoOptions.duration.options) ? (
                        <button // exempt-ui01: 视频自适应时长开关
                          type="button"
                          aria-pressed={duration === -1}
                          className={`omx-mode-pill omx-duration-auto-btn ${duration === -1 ? 'is-active' : ''}`}
                          onClick={() => setDuration(
                            duration === -1
                              ? (videoOptions.duration.defaultValue > 0 ? videoOptions.duration.defaultValue : videoOptions.duration.min)
                              : -1,
                          )}
                        >
                          自动
                        </button>
                      ) : null}
                      {referenceDurationAlignment?.available ? (
                        <button // exempt-ui01: 对齐参考视频时长按钮
                          type="button"
                          data-testid="omx-duration-align-btn"
                          disabled={Boolean(referenceDurationAlignment.disabled)}
                          aria-pressed={Boolean(referenceDurationAlignment.alreadyAligned)}
                          title={referenceDurationAlignment.message
                            || (referenceDurationAlignment.clamped
                              ? (referenceDurationAlignment.clampedBy === 'combined_limit'
                                ? '已按模型联合时长上限夹紧'
                                : '已按模型最大时长夹紧')
                              : '对齐当前最长参考视频时长')}
                          className={`omx-duration-align-btn${referenceDurationAlignment.alreadyAligned ? ' is-active' : ''}`}
                          onClick={() => {
                            if (!referenceDurationAlignment.disabled && referenceDurationAlignment.targetDuration != null) {
                              setDuration(referenceDurationAlignment.targetDuration);
                            }
                          }}
                        >
                          {referenceDurationAlignment.label}
                        </button>
                      ) : null}
                    </div>
                    <span className="omx-duration-val-text">{formatDurationLabel(duration)}</span>
                  </div>
                  {useDiscreteDuration ? (
                    <div className="omx-mode-track">
                      {videoOptions.duration.options.map((opt) => (
                        <button // exempt-ui01: 视频离散时长按钮
                          key={opt}
                          type="button"
                          aria-pressed={duration === opt}
                          aria-disabled={isSingleDuration ? 'true' : undefined}
                          disabled={isSingleDuration}
                          title={isSingleDuration ? '当前线路仅支持此时长' : undefined}
                          className={`omx-mode-pill ${duration === opt ? 'is-active' : ''}${isSingleDuration ? ' is-readonly' : ''}`}
                          onClick={() => { if (!isSingleDuration) setDuration(opt); }}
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

              {!hasAnyVideoControl ? (
                <div className="omx-param-title" role="status">当前模型使用默认参数</div>
              ) : null}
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
export function MediaConfigControls({ config, showModeSwitch = true, showModelSummary = false, compact = false, showOpMode = true, onModelChange, referenceDurationAlignment = null }) {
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
        referenceDurationAlignment={referenceDurationAlignment}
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
