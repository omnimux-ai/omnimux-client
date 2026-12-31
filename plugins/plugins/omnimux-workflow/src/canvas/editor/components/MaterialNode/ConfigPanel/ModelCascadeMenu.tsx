/**
 * ModelCascadeMenu — 画布节点三级级联浮层选择菜单（品牌 → 型号 → 渠道策略）。
 *
 * 数据真源：上游目录行自带的 `channelGroups`（中枢目录由网关快照推导，经
 * `/omnimux-workflow/api/capabilities` 透传）。菜单不再持有任何本地线路集合或价格表：
 * 显示什么线路、什么价格、什么约束，全部等于目录给的那一份。
 * 选择结果经 `onSelect` 写回 `node.data.params.model` 与 `params.routing`，由
 * `materialGatewayExecutor` 透传给中枢。
 *
 * 交互约定（Issue #1402）：
 * 1. 品牌列只显示产品真名（OpenAI / Google / Claude …），不出现「全能模型 X」这类聚合名；
 *    品牌由当前模态的目录推导，只列真有型号的品牌。
 * 2. 悬停即切换子菜单与高亮，不需要点击；**点击才写入节点**（悬停只预览，鼠标扫过不会改配置）。
 * 3. 渐进展开：当前选中链默认显示三级；悬停到非选中品牌时只显示二级（型号），
 *    悬停到某个型号后才显示三级（渠道）——即「选中激活显示三级，悬停激活只显示下级」。
 * 4. 点击型号时采用目录标记的默认线路。没有默认的型号先展开线路列，等待用户选择。
 */

import React, { useState, useMemo, useCallback, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import { ModelBrandIcon } from '../../../../ui/ModelBrandIcon';
import { useT } from '../../../../i18n/index.ts';
import { useCanvasDismissLayer } from '../../../utils/canvasDismissLayer.ts';
import { createCascadeAimController } from './cascadeMenuAim';
import {
  groupPickerCandidates,
  isPickerCandidate,
  resolveModelMenuItemCopy,
  type PickerCandidate,
  type PickerCandidateGroup,
} from './modelPickerCandidates';
import {
  formatBillingLabel,
  formatChannelGroupLabel,
  formatPriceChip,
  formatPriceLabel,
  resolveModelChannelGroups,
  rowChannelGroups,
  parseModelAndGroup,
  isByokGroup,
  buildChannelSelectionPayload,
  findDefaultChannelGroup,
  findSelectedChannelGroup,
  isChannelGroupAvailable,
  resolveGroupMediaCapabilities,
  type ChannelGroupItem,
  type GroupMediaCapability,
  type RuntimeByokChannelSettings,
} from './channelGroups';
import type { CatalogBrandMeta, OperationContractDto } from '../../../../../shared/api.ts';
import type { ChannelFallbackState } from './channelContractReconciler';
import { groupMatchesEffectiveVideoVersion } from '../../../../../shared/validation/lineConstraints.ts';

export type RouteStrategy = 'auto' | 'stability_first' | 'cost_first';

export interface ModelCascadeSelectValue {
  modelId: string;
  strategy: RouteStrategy;
  /** Omitted when the node cannot carry channel routing (text nodes). */
  allowedGroups?: string[];
  channelGroupId?: string;
  sourceType?: 'official' | 'byok';
}

export interface ModelCascadeMenuProps {
  modelValue: string;
  routing?: {
    strategy?: RouteStrategy;
    allowedGroups?: string[];
    channelGroupId?: string;
    sourceType?: 'official' | 'byok';
    [key: string]: unknown;
  };
  options: readonly PickerCandidate[];
  brands?: Readonly<Record<string, CatalogBrandMeta>> | null;
  execBusy?: boolean;
  runtimeSettings?: RuntimeByokChannelSettings | null;
  fallbackState?: ChannelFallbackState | null;
  lineSelectionRequired?: boolean;
  onSelect: (value: ModelCascadeSelectValue) => void;
}

const Chip: React.FC<{ tone?: 'danger' | 'muted'; children: React.ReactNode }> = ({ tone = 'muted', children }) => (  <span
    style={{
      fontSize: 10,
      padding: '1px 5px',
      borderRadius: 4,
      background: tone === 'danger'
        ? 'color-mix(in srgb, var(--wb-danger, var(--dsw-alias-state-error-primary)) 12%, transparent)'
        : 'var(--wf-cascade-hover)',
      color: 'var(--wf-cascade-foreground)',
      fontWeight: tone === 'danger' ? 600 : 400,
    }}
  >
    {children}
  </span>
);

const GROUP_MEDIA_CHIP_LABEL: Record<GroupMediaCapability['type'], string> = {
  image: '图',
  video: '视频',
  audio: '音频',
};

function groupMediaChipText(capability: GroupMediaCapability): string {
  return `≤${capability.max} ${GROUP_MEDIA_CHIP_LABEL[capability.type]}`;
}

/**
 * 读取浮层要用的不透明表面色。
 *
 * 浮层必须 portal 到 `document.body`：画布所在的宿主面板带 `contain: layout`，
 * 它会让该面板成为 `position: fixed` 后代的包含块，portal 进画布内会让
 * `left/bottom`（相对视口计算）整体错位。
 *
 * 代价是拿不到画布主题 token（`.wf-canvas-root` 作用域的 `--wb-*`），
 * 所以这里在打开时把画布的真实表面色解析出来内联使用。
 */
function resolvePopoverSurface(anchor: HTMLElement | null): string {
  const root = anchor?.closest('.wf-canvas-root');
  if (root) {
    const token = getComputedStyle(root).getPropertyValue('--wb-surface-elevated').trim();
    if (token) return token;
  }
  const panel = anchor?.closest('.wf-config-panel');
  if (panel) {
    const painted = getComputedStyle(panel).backgroundColor;
    if (painted && painted !== 'rgba(0, 0, 0, 0)') return painted;
  }
  return 'var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base))';
}

/** 三列全开时的最大宽度；定位锚点固定按它钳制，避免列数变化导致浮层横移。 */
const POPOVER_MAX_WIDTH = 814;
/** 面板三列默认最小高度与最高弹性封顶高度（Issue #2191 UI 规格：最小 160px 自适应包裹，最高 400px 封顶防溢出）。 */
export const POPOVER_MIN_HEIGHT = 160;
export const POPOVER_MAX_HEIGHT = 400;
/** 向后兼容常量 */
export const POPOVER_HEIGHT = POPOVER_MAX_HEIGHT;

const CASCADE_THEME_TOKENS = [
  '--wb-text-primary',
  '--wb-text-secondary',
  '--wb-danger',
  '--wb-accent',
  '--wb-shadow-pop',
] as const;

/**
 * 量尺宿主：离屏、不可见、不可交互。
 *
 * 里面的列与真实列共用同一批类名与子组件，只是不挂事件，量到的自然高度因此与
 * 真实渲染逐像素一致（换行、图标、间距全同）。
 */
const PROBE_HOST_STYLE: React.CSSProperties = {
  position: 'fixed',
  left: -99999,
  top: 0,
  visibility: 'hidden',
  pointerEvents: 'none',
};

/** 量尺不参与选中，用同一个空数组避免每次渲染换新引用。 */
const NO_GROUP_IDS: readonly string[] = [];

function hasChannelColumn(groups: readonly ChannelGroupItem[], lineSelectionRequired: boolean): boolean {
  return groups.length > 1 || (groups.length === 1 && (lineSelectionRequired || !findDefaultChannelGroup(groups)));
}

const ChannelRow: React.FC<{
  group: ChannelGroupItem;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  modelOperations?: readonly OperationContractDto[];
  modelContext?: { modelId?: string; modelName?: string };
}> = ({ group, checked, disabled = false, onSelect, modelOperations, modelContext }) => {
  const isAvailable = isChannelGroupAvailable(group);
  const isRowDisabled = disabled || !isAvailable;
  const isByok = isByokGroup(group);
  const displayLabel = formatChannelGroupLabel(group.label, modelContext);
  const rawFullLabel = typeof group.fullLabel === 'string' && group.fullLabel.trim()
    ? group.fullLabel.trim()
    : group.label;
  const fullLabel = rawFullLabel && rawFullLabel !== displayLabel ? rawFullLabel : undefined;
  const mediaCapabilities = resolveGroupMediaCapabilities(group, modelOperations);
  // 价格芯片只在目录真的给了可比数字时出现：表达式/token 计费的线路照实显示目录的说明文字。
  const priceChip = !isByok && typeof group.pricing?.pointsEstimate === 'number'
    ? formatPriceChip(group.pricing?.priceRatio ?? group.pricing?.discountRate)
    : '';
  const chipIsMarkup = typeof group.pricing?.priceRatio === 'number'
    ? group.pricing.priceRatio > 1
    : typeof group.pricing?.discountRate === 'number' && group.pricing.discountRate > 1;
  const billing = !isByok ? formatBillingLabel(group.pricing?.billingMode) : '';
  const priceLabel = !isByok ? formatPriceLabel(group.pricing) : '';

  return (
    <div
      role="menuitemradio"
      aria-checked={checked}
      aria-disabled={isRowDisabled}
      tabIndex={isRowDisabled ? -1 : 0}
      onClick={isRowDisabled ? undefined : onSelect}
      onKeyDown={(event) => {
        if (isRowDisabled) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}
      className={`wf-cascade-row wf-cascade-channel-row ${checked && !isRowDisabled ? 'is-checked' : ''} ${isRowDisabled ? 'is-disabled' : ''}`}
    >
      <div className="wf-cascade-channel-row__content">
        <div className="wf-cascade-channel-row__title" title={fullLabel} aria-label={fullLabel}>{displayLabel}</div>
        <div className="wf-cascade-channel-row__meta">
          {priceLabel ? (
            <span className="wf-cascade-channel-row__price">
              {priceLabel}
            </span>
          ) : null}
          {group.chipLabel ? <Chip tone="muted">{group.chipLabel}</Chip> : null}
          {priceChip ? <Chip tone={chipIsMarkup ? 'muted' : 'danger'}>{priceChip}</Chip> : null}
          {billing ? <Chip>{billing}</Chip> : null}
          {mediaCapabilities.map((capability) => (
            <Chip key={capability.type} tone="muted">{groupMediaChipText(capability)}</Chip>
          ))}
        </div>
        {group.badge ? (
          <div className="wf-cascade-channel-row__caption">
            {group.badge}
          </div>
        ) : null}
        {group.description ? (
          <div className="wf-cascade-channel-row__caption">
            {group.description}
          </div>
        ) : null}
      </div>
      <div className="wf-cascade-channel-row__check">
        {checked && !disabled ? <Check className="wf-cascade-item__check" size={14} strokeWidth={2.25} aria-hidden="true" /> : null}
      </div>
    </div>
  );
};

/**
 * 品牌项 / 型号项 / 渠道列内容：真实列与量尺列共用同一实现。
 *
 * 量尺量的是真实列的换行与间距，结构与类名一旦分叉就会量偏，所以只保留这一份实现；
 * 量尺以 `interactive=false` 摘掉事件、测试标识与 tab 停靠，其余标记逐字相同。
 */
const CascadeBrandItem: React.FC<{
  brand: PickerCandidateGroup;
  brands?: Readonly<Record<string, CatalogBrandMeta>> | null;
  isSelected: boolean;
  isBranchActive?: boolean;
  isHovered?: boolean;
  interactive?: boolean;
  onHover?: () => void;
  onSelect?: () => void;
}> = ({ brand, brands, isSelected, isBranchActive = false, isHovered = false, interactive = true, onHover, onSelect }) => (
  <button
    type="button"
    role={interactive ? 'menuitem' : undefined}
    aria-current={interactive ? isSelected : undefined}
    aria-haspopup={interactive ? 'menu' : undefined}
    aria-expanded={interactive ? isBranchActive : undefined}
    data-testid={interactive ? `wf-cascade-brand-${brand.id}` : undefined}
    tabIndex={interactive ? undefined : -1}
    onMouseEnter={interactive ? onHover : undefined}
    onClick={interactive ? onSelect : undefined}
    className={`wf-cascade-brand-item ${isSelected ? 'is-selected' : ''} ${isBranchActive ? 'is-branch-active' : ''} ${isHovered ? 'is-hovered' : ''}`}
  >
    <ModelBrandIcon
      modelId={brand.iconModelId}
      brandId={brand.brandId}
      brandName={brand.brandName}
      brandIconPath={brand.brandIconPath}
      label={brand.name}
      brands={brands}
      size={18}
    />
    <span className="wf-cascade-item__label">{brand.name}</span>
    <span className="wf-cascade-item__indicators">
      {isSelected ? <Check className="wf-cascade-item__check" size={14} strokeWidth={2.25} aria-hidden="true" /> : null}
      <ChevronRight className="wf-cascade-item__chevron" size={14} strokeWidth={1.75} aria-hidden="true" />
    </span>
  </button>
);

const CascadeModelItem: React.FC<{
  item: PickerCandidate;
  isSelected: boolean;
  isBranchActive?: boolean;
  hasSubmenu?: boolean;
  isHovered?: boolean;
  interactive?: boolean;
  onHover?: () => void;
  onSelect?: () => void;
}> = ({ item, isSelected, isBranchActive = false, hasSubmenu = false, isHovered = false, interactive = true, onHover, onSelect }) => {
  // Issue #4113（F2）：菜单徽标/title 走 i18n，不再硬编码中文。
  const t = useT();
  // 文案解析是纯函数（resolveModelMenuItemCopy），行为由单测覆盖，不靠源码 grep。
  const { title, badge } = resolveModelMenuItemCopy(item, t);
  const isDisabled = item.executable === false || item.inputIncompatible === true;
  return (
  <button
    type="button"
    role={interactive ? 'menuitem' : undefined}
    aria-current={interactive ? isSelected : undefined}
    aria-haspopup={interactive && hasSubmenu ? 'menu' : undefined}
    aria-expanded={interactive && hasSubmenu ? isBranchActive : undefined}
    data-testid={interactive ? `wf-cascade-model-${item.id}` : undefined}
    tabIndex={interactive ? undefined : -1}
    disabled={interactive && isDisabled}
    title={title}
    onMouseEnter={interactive ? onHover : undefined}
    onClick={interactive && !isDisabled ? onSelect : undefined}
    className={`wf-cascade-model-item ${isSelected ? 'is-selected' : ''} ${isBranchActive ? 'is-branch-active' : ''} ${isHovered ? 'is-hovered' : ''} ${isDisabled ? 'is-disabled' : ''}`}
  >
    <div className="wf-cascade-model-item__row">
      <span className="wf-cascade-model-item__title">
        {item.effectiveVideoVersion === undefined ? item.id : item.label}
      </span>
      <span className="wf-cascade-item__indicators">
        {item.executable === false ? (
          <span className="wf-cascade-item__badge">
            {badge}
          </span>
        ) : null}
        {isSelected ? <Check className="wf-cascade-item__check" size={14} strokeWidth={2.25} aria-hidden="true" /> : null}
        {hasSubmenu ? <ChevronRight className="wf-cascade-item__chevron" size={14} strokeWidth={1.75} aria-hidden="true" /> : null}
      </span>
    </div>
  </button>
  );
};

const CascadeChannelColumn: React.FC<{
  channelGroups: readonly ChannelGroupItem[];
  checkedIds: readonly string[];
  preview?: boolean;
  onSelect?: (groupId: string) => void;
  runtimeSettings?: RuntimeByokChannelSettings | null;
  fallbackState?: ChannelFallbackState | null;
  modelOperations?: readonly OperationContractDto[];
  modelContext?: { modelId?: string; modelName?: string };
}> = ({ channelGroups, checkedIds, preview = false, onSelect, runtimeSettings, fallbackState, modelOperations, modelContext }) => {
  const handleSelectGroup = (groupId: string) => {
    onSelect?.(groupId);
  };
  const officialGroups = useMemo(
    () => channelGroups.filter((g) => !isByokGroup(g)),
    [channelGroups],
  );
  const byokGroups = useMemo(
    () => channelGroups.filter((g) => isByokGroup(g)),
    [channelGroups],
  );

  const hasByokEnvSupport = useMemo(() => {
    if (byokGroups.length > 0) return true;
    if (fallbackState?.isFallback) return true;
    if (runtimeSettings) {
      if (runtimeSettings.runtimeKeyVerified || runtimeSettings.runtimeMediaProvider) return true;
      if (Array.isArray(runtimeSettings.byokProviders) && runtimeSettings.byokProviders.length > 0) return true;
    }
    return false;
  }, [byokGroups, fallbackState?.isFallback, runtimeSettings]);

  return (
    <>
      <div className="wf-cascade-col-header">
        渠道
      </div>

      {channelGroups.length === 0 ? (
        <div style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--wf-cascade-muted)', padding: '4px 8px' }}>
          该模型尚未配置渠道分组，请求将按模型默认通道执行。
        </div>
      ) : (
        <div className="wf-cascade-channel-sections" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {officialGroups.length > 0 ? (
            <div className="wf-cascade-channel-section">
              <div className="wf-cascade-channel-list">
                {officialGroups.map((group) => (
                  <ChannelRow
                    key={group.id}
                    group={group}
                    checked={checkedIds.includes(group.id)}
                    disabled={preview}
                    onSelect={() => handleSelectGroup(group.id)}
                    modelOperations={modelOperations}
                    modelContext={modelContext}
                  />
                ))}
              </div>
            </div>
          ) : null}

          {hasByokEnvSupport ? (
            <div
              className="wf-cascade-channel-section"
              style={officialGroups.length > 0 ? { borderTop: '1px solid var(--wf-cascade-border)', paddingTop: 8 } : undefined}
            >
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--wf-cascade-muted)', padding: '2px 8px 6px' }}>
                自备渠道
              </div>
              {byokGroups.length > 0 ? (
                <div className="wf-cascade-channel-list">
                  {byokGroups.map((group) => (
                    <ChannelRow
                      key={group.id}
                      group={group}
                      checked={checkedIds.includes(group.id)}
                      disabled={preview}
                      onSelect={() => handleSelectGroup(group.id)}
                      modelOperations={modelOperations}
                      modelContext={modelContext}
                    />
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--wf-cascade-muted)', padding: '4px 8px 6px' }}>
                  未配置自备渠道
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
};

export const ModelCascadeMenu: React.FC<ModelCascadeMenuProps> = ({
  modelValue,
  routing,
  options,
  brands,
  execBusy,
  runtimeSettings,
  fallbackState,
  lineSelectionRequired = false,
  onSelect,
}) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const modelColRef = useRef<HTMLDivElement | null>(null);
  const channelColRef = useRef<HTMLDivElement | null>(null);
  const probeRef = useRef<HTMLDivElement | null>(null);
  const aimRef = useRef<ReturnType<typeof createCascadeAimController> | null>(null);
  if (!aimRef.current) aimRef.current = createCascadeAimController();
  const [isOpen, setIsOpen] = useState(false);
  const [lockedHeight, setLockedHeight] = useState<number | null>(null);
  /** place() 只在展开时注册一次，用 ref 读锁定高度，避免闭包读到展开那一刻的旧值。 */
  const lockedHeightRef = useRef<number | null>(null);

  const selectableOptions = useMemo(
    () => options.filter((item) => item.executable !== false
      && (item.effectiveVideoVersion === undefined || item.inputIncompatible !== true
        && item.channelGroups?.some(group => groupMatchesEffectiveVideoVersion(group, item.effectiveVideoVersion!)))),
    [options],
  );
  const brandList = useMemo(() => groupPickerCandidates(selectableOptions), [selectableOptions]);
  const { modelId: canonicalModel, group: inlineGroup } = parseModelAndGroup(modelValue);
  const currentModelId = isPickerCandidate(options, canonicalModel) ? canonicalModel : '';
  const activeModelId = currentModelId;
  const activeBrandId = brandList.find((brand) => brand.rows.some((row) => row.id === activeModelId))?.id ?? '';
  const [hoverBrandId, setHoverBrandId] = useState<string | null>(null);
  const [hoverModelId, setHoverModelId] = useState<string | null>(null);

  const modelsForBrand = useCallback((brandId: string) => (
    brandList.find((brand) => brand.id === brandId)?.rows ?? []
  ), [brandList]);
  const shownBrandId = hoverBrandId ?? (activeBrandId || brandList[0]?.id || '');
  const shownModels = modelsForBrand(shownBrandId);

  // 悬停到其他品牌时先显示型号。只有一条线路且无默认时也展示线路列。
  const hoveringOtherBrand = hoverBrandId !== null && hoverBrandId !== activeBrandId;
  const channelModelId = hoverModelId ?? activeModelId;
  const isManagedChannelModel = options.some(item => item.id === channelModelId && item.effectiveVideoVersion !== undefined);
  const isManagedActiveModel = options.some(item => item.id === activeModelId && item.effectiveVideoVersion !== undefined);
  const groupsForModel = useCallback((modelId: string) => {
    const rows = rowChannelGroups(options, modelId);
    const version = options.find(item => item.id === modelId)?.effectiveVideoVersion;
    const groups = resolveModelChannelGroups(modelId, version === undefined ? rows
      : rows.filter(group => groupMatchesEffectiveVideoVersion(group, version)), runtimeSettings);
    return version === undefined ? groups : groups.filter(isChannelGroupAvailable);
  }, [options, runtimeSettings]);
  // 线路只来自上游目录行：不再有本地线路表可读，也不再需要额外的目录查询。
  const channelGroups = useMemo(
    () => isPickerCandidate(options, channelModelId)
      ? groupsForModel(channelModelId)
      : [],
    [options, channelModelId, groupsForModel],
  );
  const activeChannelGroups = useMemo(
    () => isPickerCandidate(options, activeModelId)
      ? groupsForModel(activeModelId)
      : [],
    [options, activeModelId, groupsForModel],
  );
  const channelModelOperations = useMemo(
    () => options.find((item) => item.id === channelModelId)?.operations,
    [options, channelModelId],
  );
  const showChannelColumn = hasChannelColumn(channelGroups, lineSelectionRequired && channelModelId === activeModelId)
    && (!hoveringOtherBrand || hoverModelId !== null);
  const isChannelPreview = hoverModelId !== null && hoverModelId !== activeModelId;
  const isReadOnlyPreview = isChannelPreview && !isManagedChannelModel && Boolean(findDefaultChannelGroup(channelGroups));
  const activeGroup = lineSelectionRequired ? undefined
    : findSelectedChannelGroup(activeChannelGroups, routing, inlineGroup, isManagedActiveModel);
  const selectedGroupIds = activeGroup ? [activeGroup.id] : NO_GROUP_IDS;

  // 外部候选或选择变化后丢弃预览，选中态直接由合法持久值派生。
  useEffect(() => {
    setHoverBrandId(null);
    setHoverModelId(null);
  }, [currentModelId, options]);

  const emit = useCallback((modelId: string, groupIds: string[]) => {
    if (!isPickerCandidate(options, modelId)) return;
    const groups = groupsForModel(modelId);
    const payload = buildChannelSelectionPayload(modelId, groupIds, groups);
    if (!payload) return;
    const managed = options.some(item => item.id === modelId && item.effectiveVideoVersion !== undefined);
    if (managed && groupIds.length !== 1) return;
    onSelect(managed && payload.sourceType !== 'byok'
      ? { ...payload, channelGroupId: groupIds[0], sourceType: 'official' } : payload);
  }, [onSelect, options, groupsForModel]);

  /** 悬停只切换预览；写入节点只发生在点击与渠道单选。安全三角防止斜移误触。 */
  const handleBrandHover = useCallback((brandId: string) => {
    const aim = aimRef.current!;
    if (brandId === shownBrandId) {
      aim.cancel('brand');
      return;
    }
    aim.requestHover(
      'brand',
      brandId,
      modelColRef.current?.getBoundingClientRect() ?? null,
      () => {
        aim.cancel('model');
        setHoverBrandId(brandId);
        setHoverModelId(null);
      },
    );
  }, [shownBrandId]);

  const handleModelHover = useCallback((modelId: string) => {
    const aim = aimRef.current!;
    if (modelId === channelModelId) {
      aim.cancel('model');
      return;
    }
    aim.requestHover(
      'model',
      modelId,
      showChannelColumn ? (channelColRef.current?.getBoundingClientRect() ?? null) : null,
      () => {
        setHoverModelId(modelId);
      },
    );
  }, [channelModelId, showChannelColumn]);

  const handlePopoverLeave = useCallback(() => {
    // 离开边缘重置指针轨迹并取消待决切换，不立刻把预览弹回已提交品牌。
    aimRef.current?.reset();
  }, []);

  const handleSelectModel = useCallback((modelId: string) => {
    aimRef.current?.reset();
    if (!isPickerCandidate(options, modelId)) return;
    const candidate = options.find((item) => item.id === modelId);
    if (candidate?.executable === false || candidate?.inputIncompatible === true) return;
    const groups = groupsForModel(modelId);
    const defaultGroup = findDefaultChannelGroup(groups);
    if ((modelId === activeModelId && activeGroup) || (groups.length > 0 && !defaultGroup)) {
      setHoverModelId(modelId);
      return;
    }
    setHoverBrandId(null);
    setHoverModelId(null);
    emit(modelId, defaultGroup ? [defaultGroup.id] : []);
  }, [options, groupsForModel, activeModelId, activeGroup, emit]);

  const handleBrandClick = useCallback((brandId: string) => {
    aimRef.current?.reset();
    const models = modelsForBrand(brandId);
    if (models.some((item) => item.effectiveVideoVersion !== undefined)) {
      handleBrandHover(brandId);
      return;
    }
    const targetModelId = models.find((item) => item.executable !== false)?.id;
    if (!targetModelId) return;
    handleBrandHover(brandId);
    handleSelectModel(targetModelId);
  }, [handleBrandHover, handleSelectModel, modelsForBrand]);

  const handleSelectGroup = useCallback((groupId: string) => {
    aimRef.current?.reset();
    if (isReadOnlyPreview) return;
    emit(channelModelId, [groupId]);
  }, [isReadOnlyPreview, channelModelId, emit]);

  const handlePopoverKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
    const popover = popoverRef.current;
    if (!popover) return;
    const target = event.target as HTMLElement | null;
    const col = target?.closest('.wf-loomi-col') as HTMLElement | null;
    const focusableIn = (selector: string): HTMLElement[] => {
      const column = popover.querySelector(selector);
      if (!column) return [];
      return Array.from(
        column.querySelectorAll<HTMLElement>('button[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not([aria-disabled="true"])'),
      );
    };
    const moveFocus = (el: HTMLElement | undefined) => {
      if (!el) return;
      aimRef.current?.reset();
      el.focus();
      const brandTestId = el.getAttribute('data-testid');
      if (brandTestId?.startsWith('wf-cascade-brand-')) {
        const id = brandTestId.slice('wf-cascade-brand-'.length);
        setHoverBrandId(id);
        setHoverModelId(null);
      } else if (brandTestId?.startsWith('wf-cascade-model-')) {
        setHoverModelId(brandTestId.slice('wf-cascade-model-'.length));
      }
    };
    if (!col) {
      if (key === 'ArrowDown' || key === 'Home') {
        event.preventDefault();
        moveFocus(focusableIn('.wf-loomi-col--brand[role="group"]')[0]);
      }
      return;
    }
    const isBrandCol = col.classList.contains('wf-loomi-col--brand');
    const isModelCol = col.classList.contains('wf-loomi-col--model');
    const isChannelCol = col.classList.contains('wf-loomi-col--channel');
    const colSelector = isBrandCol
      ? '.wf-loomi-col--brand[role="group"]'
      : isModelCol
        ? '.wf-loomi-col--model[role="group"]'
        : '.wf-loomi-col--channel[role="group"]';
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      const items = focusableIn(colSelector);
      if (!items.length) return;
      event.preventDefault();
      const index = target ? items.indexOf(target) : -1;
      const nextIndex = key === 'Home'
        ? 0
        : key === 'End'
          ? items.length - 1
          : key === 'ArrowDown'
            ? (index + 1 + items.length) % items.length
            : (index - 1 + items.length) % items.length;
      moveFocus(items[nextIndex]);
      return;
    }
    if (key === 'ArrowRight') {
      if (isBrandCol) {
        const models = focusableIn('.wf-loomi-col--model[role="group"]');
        if (!models.length) return;
        event.preventDefault();
        const preferred = models.find((el) => el.classList.contains('is-selected')) ?? models[0];
        moveFocus(preferred);
      } else if (isModelCol && showChannelColumn) {
        const channels = focusableIn('.wf-loomi-col--channel[role="group"]');
        if (!channels.length) return;
        event.preventDefault();
        const preferred = channels.find((el) => el.getAttribute('aria-checked') === 'true') ?? channels[0];
        moveFocus(preferred);
      }
      return;
    }
    if (key === 'ArrowLeft') {
      if (isChannelCol) {
        const models = focusableIn('.wf-loomi-col--model[role="group"]');
        if (!models.length) return;
        event.preventDefault();
        const preferred = models.find((el) => el.getAttribute('data-testid') === `wf-cascade-model-${channelModelId}`)
          ?? models.find((el) => el.classList.contains('is-branch-active'))
          ?? models[0];
        moveFocus(preferred);
      } else if (isModelCol) {
        const brands = focusableIn('.wf-loomi-col--brand[role="group"]');
        if (!brands.length) return;
        event.preventDefault();
        const preferred = brands.find((el) => el.getAttribute('data-testid') === `wf-cascade-brand-${shownBrandId}`)
          ?? brands.find((el) => el.classList.contains('is-branch-active'))
          ?? brands[0];
        moveFocus(preferred);
      }
    }
  }, [channelModelId, shownBrandId, showChannelColumn]);

  const [popoverPos, setPopoverPos] = useState<{ bottom: number; left: number }>({ bottom: 44, left: 16 });

  useLayoutEffect(() => {
    if (!isOpen) {
      lockedHeightRef.current = null;
      setLockedHeight(null);
      return;
    }
    const host = probeRef.current;
    if (!host) return;
    let tallest = POPOVER_MIN_HEIGHT;
    for (const column of host.querySelectorAll<HTMLElement>('[data-cascade-probe-col]')) {
      tallest = Math.max(tallest, column.getBoundingClientRect().height);
    }
    const locked = Math.min(POPOVER_MAX_HEIGHT, Math.max(POPOVER_MIN_HEIGHT, Math.round(tallest)));
    lockedHeightRef.current = locked;
    setLockedHeight((prev) => (prev === locked ? prev : locked));
  }, [isOpen, brandList, runtimeSettings, fallbackState?.isFallback]);

  /** 量尺内容只依赖候选集与运行时配置，悬停引发的重渲染在这棵子树上直接 bail out。 */
  const probeColumns = useMemo(() => (
    <>
      <div className="wf-loomi-col wf-loomi-col--brand" data-cascade-probe-col="">
        <div className="wf-cascade-col-header">品牌</div>
        {brandList.map((brand) => (
          <CascadeBrandItem key={brand.id} brand={brand} brands={brands} isSelected={false} interactive={false} />
        ))}
      </div>
      {brandList.map((brand) => (
        <div key={brand.id} className="wf-loomi-col wf-loomi-col--model" data-cascade-probe-col="">
          <div className="wf-cascade-col-header">型号</div>
          {brand.rows.map((item) => (
            <CascadeModelItem
              key={item.id}
              item={item}
              isSelected={false}
              hasSubmenu={hasChannelColumn(groupsForModel(item.id), lineSelectionRequired && item.id === activeModelId)}
              interactive={false}
            />
          ))}
        </div>
      ))}
      {brandList.flatMap((brand) => brand.rows).map((item) => {
        const groups = groupsForModel(item.id);
        // The sole default can also become visible when the saved line needs reselection.
        if (!groups.length) return null;
        return (
          <div key={item.id} className="wf-loomi-col wf-loomi-col--channel" data-cascade-probe-col="">
            <CascadeChannelColumn
              channelGroups={groups}
              checkedIds={NO_GROUP_IDS}
              runtimeSettings={runtimeSettings}
              fallbackState={fallbackState}
              modelOperations={item.operations}
              modelContext={{ modelId: item.id, modelName: item.label }}
            />
          </div>
        );
      })}
    </>
  ), [brandList, brands, groupsForModel, runtimeSettings, fallbackState, lineSelectionRequired, activeModelId]);

  useEffect(() => {
    if (!isOpen) return;
    const place = () => {
      const anchor = triggerRef.current;
      const popover = popoverRef.current;
      if (!anchor || !popover) return;
      const rect = anchor.getBoundingClientRect();
      // The body portal needs the same scoped foreground and surface as the canvas.
      const theme = getComputedStyle(anchor);
      popover.style.setProperty('--wf-cascade-surface', resolvePopoverSurface(triggerRef.current));
      for (const token of CASCADE_THEME_TOKENS) {
        popover.style.setProperty(token, theme.getPropertyValue(token));
      }
      setPopoverPos({
        bottom: Math.max(8, Math.min(window.innerHeight - rect.top + 8, Math.max(8, window.innerHeight - (lockedHeightRef.current ?? POPOVER_MAX_HEIGHT) - 12))),
        left: Math.max(12, Math.min(rect.left, Math.max(12, window.innerWidth - POPOVER_MAX_WIDTH - 12))),
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [isOpen]);

  useCanvasDismissLayer({
    open: isOpen,
    containsTarget: (target) => Boolean(
      triggerRef.current?.contains(target) || popoverRef.current?.contains(target),
    ),
    onDismiss: () => setIsOpen(false),
    returnFocusRef: triggerRef,
  });

  useEffect(() => {
    if (isOpen) return;
    aimRef.current?.reset();
    setHoverBrandId(null);
    setHoverModelId(null);
  }, [isOpen]);

  useEffect(() => () => {
    aimRef.current?.reset();
  }, []);

  const { modelId: triggerModelId } = parseModelAndGroup(activeModelId);
  const activeOption = options.find((item) => item.id === activeModelId);
  const managedModelLabel = isManagedActiveModel ? activeOption?.label : undefined;
  const managedGroupLabelFull = isManagedActiveModel
    ? (activeGroup?.fullLabel || activeGroup?.label)
    : undefined;
  const needsLineSelection = lineSelectionRequired
    || (activeChannelGroups.length > 0 && !activeGroup && !findDefaultChannelGroup(activeChannelGroups));
  const managedGroupLabel = formatChannelGroupLabel(managedGroupLabelFull, {
    modelId: triggerModelId,
    modelName: activeOption?.label,
  });
  const triggerDisplayText = needsLineSelection
    ? `${managedModelLabel ?? triggerModelId} / 待重新选择`
    : managedModelLabel
      ? [managedModelLabel, managedGroupLabel].filter(Boolean).join(' / ')
      : triggerModelId || '待重新选择';
  const triggerTitle = managedGroupLabelFull ? `${managedModelLabel} / ${managedGroupLabelFull}` : triggerDisplayText;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="wf-model-cascade-capsule"
        data-testid="wf-model-cascade-trigger"
        disabled={execBusy}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={triggerTitle}
        onClick={() => setIsOpen((prev) => !prev)}
      >
        <ModelBrandIcon
          modelId={activeModelId}
          brandId={activeOption?.brandId}
          brandName={activeOption?.brandName}
          brandIconPath={activeOption?.brandIconPath}
          family={activeOption?.family}
          label={activeOption?.label}
          brands={brands}
          size={15}
        />
        <span className="wf-model-cascade-capsule__name">{triggerDisplayText}</span>

        <ChevronDown className="wf-model-cascade-capsule__chevron" size={14} strokeWidth={1.75} />
      </button>

      {isOpen && typeof document !== 'undefined'
        ? createPortal(
          <div
            ref={popoverRef}
            className="wf-model-cascade-popover wf-loomi-popover nodrag nopan"
            role="menu"
            aria-label="选择模型与渠道策略"
            onMouseMove={(event) => aimRef.current?.recordPointer(event.clientX, event.clientY)}
            onMouseLeave={handlePopoverLeave}
            onKeyDown={handlePopoverKeyDown}
            style={{
              bottom: popoverPos.bottom,
              left: popoverPos.left,
              ...(lockedHeight === null ? null : { height: lockedHeight }),
            }}
          >
            {/* 栏 1：品牌 */}
            <div
              role="group"
              aria-label="选择品牌"
              className="wf-loomi-col wf-loomi-col--brand"
              onMouseEnter={() => aimRef.current?.cancel('model')}
            >
              <div className="wf-cascade-col-header">品牌</div>
              {brandList.map((brand) => {
                const isSelected = activeBrandId === brand.id;
                const isBranchActive = shownBrandId === brand.id;
                const isHovered = isBranchActive && hoverBrandId !== null;
                return (
                  <CascadeBrandItem
                    key={brand.id}
                    brand={brand}
                    brands={brands}
                    isSelected={isSelected}
                    isBranchActive={isBranchActive}
                    isHovered={isHovered}
                    onHover={() => handleBrandHover(brand.id)}
                    onSelect={() => handleBrandClick(brand.id)}
                  />
                );
              })}
            </div>

            {/* 栏 2：型号 */}
            <div
              ref={modelColRef}
              role="group"
              aria-label="选择模型版本"
              className="wf-loomi-col wf-loomi-col--model"
              onMouseEnter={() => aimRef.current?.cancel('brand')}
            >
              <div className="wf-cascade-col-header">型号</div>
              {shownModels.map((item) => {
                const isSelected = activeModelId === item.id;
                const modelGroups = groupsForModel(item.id);
                const modelHasSubmenu = hasChannelColumn(modelGroups, lineSelectionRequired && item.id === activeModelId);
                const isBranchActive = modelHasSubmenu
                  ? (channelModelId === item.id && showChannelColumn)
                  : (isSelected && hoverModelId === null) || hoverModelId === item.id;
                const isHovered = hoverModelId === item.id;
                return (
                  <CascadeModelItem
                    key={item.id}
                    item={item}
                    isSelected={isSelected}
                    isBranchActive={isBranchActive}
                    hasSubmenu={modelHasSubmenu}
                    isHovered={isHovered}
                    onHover={() => handleModelHover(item.id)}
                    onSelect={() => handleSelectModel(item.id)}
                  />
                );
              })}
            </div>

            {/* 栏 3：渠道分组单选 */}
            {showChannelColumn ? (
              <div
                ref={channelColRef}
                role="group"
                aria-label="选择渠道策略"
                className="wf-loomi-col wf-loomi-col--channel"
                onMouseEnter={() => aimRef.current?.cancel('model')}
              >
                <CascadeChannelColumn
                  channelGroups={channelGroups}
                  checkedIds={isChannelPreview ? NO_GROUP_IDS : selectedGroupIds}
                  preview={isReadOnlyPreview}
                  onSelect={handleSelectGroup}
                  runtimeSettings={runtimeSettings}
                  fallbackState={fallbackState}
                  modelOperations={channelModelOperations}
                  modelContext={{
                    modelId: channelModelId,
                    modelName: options.find((item) => item.id === channelModelId)?.label,
                  }}
                />
              </div>
            ) : null}

            {/* 量尺：离屏渲染候选集里所有可能的列形态，只量高度，不进无障碍树、不可交互 */}
            <div ref={probeRef} aria-hidden="true" style={PROBE_HOST_STYLE}>
              {probeColumns}
            </div>
          </div>,
          document.body,
        )
        : null}
    </>
  );
};
