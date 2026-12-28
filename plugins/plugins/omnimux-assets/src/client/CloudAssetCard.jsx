import { useCallback, useEffect, useRef, useState } from 'react'
import { IconButton } from 'dsh-ui-kit'
import {
  AudioIcon,
  ChatIcon,
  CheckIcon,
  DocIcon,
  ImageIcon,
  PauseIcon,
  PlayIcon,
  StarIcon,
  VideoIcon,
} from './icons.jsx'
import { activateRowKeydown } from './a11y.js'
import { addCloudAssetToConversation } from './add-to-chat.js'
import { cloudMediaUrl } from './api.js'
import { cleanCloudDisplayText, cloudAudioTheme, cloudCardKind, coverLadderOf, isOfficialVoicePreviewAsset, isOfficialVoicePreviewPlayable, nextLadderStep, permitsCloudAction } from './cloud-feed-helpers.js'
import { coverRatioCache } from './ratio-cache.js'
import { bareVideoQueue } from './bare-video-queue.js'

/** Media type -> tile icon, for a media row whose picture and clip are both gone. */
const TYPE_ICON = {
  audio: AudioIcon,
  video: VideoIcon,
  image: ImageIcon,
  document: DocIcon,
  other: DocIcon,
}

/** Thumb classes; the playable variant also becomes the card's play control. */
const THUMB_CLASS = 'omnimux-assets-card-thumb omnimux-assets-cloud-thumb'
const PLAYABLE_THUMB_CLASS = `${THUMB_CLASS} omnimux-assets-cloud-thumb--action omnimux-assets-focusable`
/** Clip classes; the bare variant is the tile's face instead of a hover overlay. */
const PREVIEW_CLASS = 'omnimux-assets-cloud-preview'
const BARE_PREVIEW_CLASS = `${PREVIEW_CLASS} omnimux-assets-cloud-preview--bare`

/**
 * 缺省读面：没有控制器注入时（例如只渲染骨架的场合）两张卡都按「未保存」渲染。
 * 逐文件声明而不跨文件共享，避免在两个互相 import 的文件之间多出一个导出。
 */
const NO_IDS = new Set()

/**
 * 指针在卡片上停留多久才自动试听（Issue #3875）。
 *
 * 一排卡片被快速划过时，零延迟起播会逐张下载 400 KB 级的原声，把正在加载的
 * 封面挤慢；200 ms 足够滤掉「只是路过」，又短到不会被当成没反应。显式点击
 * 播放键不经过这个门槛。
 */
export const HOVER_AUDITION_DELAY_MS = 200

/**
 * 无封面视频的首帧取帧点。
 *
 * `preload="metadata"` 只保证读到时长和尺寸，暂停状态下停在第 0 秒并不保证
 * 已经解码出一帧；把播放头移到 1ms 会触发一次 seek，浏览器才会把首帧画到
 * `<video>` 上。0.001s 对正常成片都在第一帧内，观感仍是开头画面。
 */
export const BARE_CLIP_FIRST_FRAME_SECONDS = 0.001

/** 无封面视频首帧加载槽位的兜底超时，防止单条卡顿饿死队列后续卡片。 */
export const BARE_CLIP_QUEUE_TIMEOUT_MS = 8000

/**
 * Tile media.
 *
 * The tile draws the picture it actually has, in one fixed order: the cover the
 * catalog published; for a picture row its own file (`which=media`, since an
 * image is its own cover); and otherwise the clip's first frame.
 *
 * An `<img>` is only ever pointed at a picture. The tile used to retry a failed
 * cover against `which=media` for every type, which for a clip means asking the
 * browser to draw an mp4: that request can only fail, the row was marked broken,
 * and a card whose clip was perfectly fine collapsed into a grey type icon. A
 * clip with no picture above it now *is* the face of the tile, decoding the frame
 * it shows (`preload="metadata"`); a clip that does have a poster keeps
 * `preload="none"`, so a 24-card page issues no clip requests up front.
 *
 * `hovering` belongs to the card and covers all of it, so what plays is what the
 * stylesheet already fades in.
 * @param {{ asset: any, broken: boolean, onBroken: () => void, hovering: boolean }} props
 */
/**
 * The tile's picture surface, exported so its fallback ladder can be exercised
 * as real DOM behaviour instead of by matching source text (#3879).
 */
export function CloudTileMedia(props) {
  const { asset, broken, onBroken, hovering, priority = 'auto' } = props
  /**
   * How far down the picture ladder this tile has fallen.
   *
   * 0 = the published thumbnail, 1 = the original cover, 2 = the Host route
   * (legacy `file:` rows and catalogs built before thumbnails), 3 = give up.
   * Each step only advances on a real load failure, so a working thumbnail is
   * never traded for a heavier original.
   */
  const initialBareVisible = typeof IntersectionObserver !== 'function'
  const [tileState, setTileState] = useState(() => ({
    assetId: asset.id,
    srcStep: 0,
    bareVisible: initialBareVisible,
    bareSlotReady: false,
  }))
  const isCurrentAsset = tileState.assetId === asset.id
  const srcStep = isCurrentAsset ? tileState.srcStep : 0
  const bareVisible = isCurrentAsset ? tileState.bareVisible : initialBareVisible
  const bareSlotReady = isCurrentAsset ? tileState.bareSlotReady : false

  const setSrcStep = (nextStep) => {
    setTileState((prev) => ({
      assetId: asset.id,
      srcStep: nextStep,
      bareVisible: prev.assetId === asset.id ? prev.bareVisible : initialBareVisible,
      bareSlotReady: prev.assetId === asset.id ? prev.bareSlotReady : false,
    }))
  }
  const setBareVisible = (nextVisible) => {
    setTileState((prev) => ({
      assetId: asset.id,
      srcStep: prev.assetId === asset.id ? prev.srcStep : 0,
      bareVisible: nextVisible,
      bareSlotReady: prev.assetId === asset.id ? prev.bareSlotReady : false,
    }))
  }
  const setBareSlotReady = (nextReady) => {
    setTileState((prev) => ({
      assetId: asset.id,
      srcStep: prev.assetId === asset.id ? prev.srcStep : 0,
      bareVisible: prev.assetId === asset.id ? prev.bareVisible : initialBareVisible,
      bareSlotReady: nextReady,
    }))
  }

  const videoRef = useRef(/** @type {HTMLVideoElement | null} */ (null))
  const releaseBareSlotRef = useRef(/** @type {(() => void) | null} */ (null))

  const isVideo = asset.mediaType === 'video'
  const ladder = coverLadderOf(asset, cloudMediaUrl)
  const imageSrc = ladder[srcStep] ?? ''
  const hasClip = asset.hasMedia === true
  // The clip is mounted for every video row — that is what plays on hover — and
  // for any other row whose file is the only thing left to draw. It is bare when
  // no picture sits above it, which is when it has to be visible on its own.
  const showClip = hasClip && (isVideo || !asset.revision && imageSrc === '')
  const bareClip = showClip && imageSrc === ''
  // 有封面的视频卡在非悬停态不预先挂载空闲 <video> 节点，仅悬停或退化为无封面时挂载。
  const mountClip = bareClip && !asset.revision || (showClip && hovering)
  const bareCanLoad = bareClip && bareSlotReady

  useEffect(() => {
    setTileState((prev) => (prev.assetId === asset.id ? prev : {
      assetId: asset.id,
      srcStep: 0,
      bareVisible: typeof IntersectionObserver !== 'function',
      bareSlotReady: false,
    }))
  }, [asset.id])

  // 无封面视频先经视口门控，离屏绝不抢占 HTTP/2 带宽与解码器。
  useEffect(() => {
    if (broken || !bareClip || bareVisible) return undefined
    const node = videoRef.current
    if (!node || typeof IntersectionObserver !== 'function') {
      setBareVisible(true)
      return undefined
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setBareVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: '80px 0px' })
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [broken, bareClip, bareVisible, asset.id])

  // 进入视口后经全局并发队列申请槽位（最多 3 路同时解首帧）。
  useEffect(() => {
    if (broken || !bareClip || !bareVisible) return undefined
    let active = true
    let timeoutId = null
    const release = bareVideoQueue.acquire(() => {
      if (!active) return
      setBareSlotReady(true)
      timeoutId = setTimeout(() => {
        if (releaseBareSlotRef.current) {
          const fn = releaseBareSlotRef.current
          releaseBareSlotRef.current = null
          fn()
        }
      }, BARE_CLIP_QUEUE_TIMEOUT_MS)
    })
    const releaseOnce = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId)
        timeoutId = null
      }
      release()
    }
    releaseBareSlotRef.current = releaseOnce
    return () => {
      active = false
      releaseBareSlotRef.current = null
      releaseOnce()
      setBareSlotReady(false)
    }
  }, [broken, bareClip, bareVisible, asset.id])

  useEffect(() => {
    const element = videoRef.current
    if (!element) return undefined
    if (bareClip && !bareCanLoad) return undefined
    if (hovering) {
      void element.play().catch((error) => {
        if (error?.name !== 'AbortError' && error?.name !== 'NotAllowedError') {
          console.warn('[omnimux-assets] cloud tile preview play failed:', error?.message || error)
        }
      })
    } else {
      element.pause()
      // A bare clip must stay parked on its decoded first frame; 0 would be a
      // no-op for a paused element and can leave the surface blank again.
      element.currentTime = bareClip ? BARE_CLIP_FIRST_FRAME_SECONDS : 0
    }
    return () => {
      element.pause()
      if (!bareClip && hovering) {
        element.removeAttribute('src')
        if (typeof element.load === 'function') element.load()
      }
    }
  }, [hovering, bareClip, bareCanLoad, mountClip])

  // 获得视口与并发槽位后才触发无封面视频的首帧元数据读取。
  useEffect(() => {
    const element = videoRef.current
    if (!element || !bareCanLoad || element.readyState > 0 || (element.networkState && element.networkState > 0)) return
    element.load()
  }, [bareCanLoad])

  const Icon = TYPE_ICON[asset.mediaType] ?? DocIcon
  if (broken) return <Icon size={22} />

  const releaseBareSlot = () => {
    if (releaseBareSlotRef.current) {
      const fn = releaseBareSlotRef.current
      releaseBareSlotRef.current = null
      fn()
    }
  }

  const handleImageError = () => {
    const next = nextLadderStep({ ladder, step: srcStep, mediaType: asset.mediaType, hasClip })
    if (next.kind === 'advance') {
      setSrcStep(next.step)
      return
    }
    if (next.kind === 'hand-over-to-clip') setSrcStep(ladder.length)
    else onBroken()
  }

  const handleVideoError = () => {
    releaseBareSlot()
    if (bareClip) onBroken()
  }

  const handleVideoLoadedMetadata = () => {
    releaseBareSlot()
    const element = videoRef.current
    if (!element) return
    const width = Number(element.videoWidth) || 0
    const height = Number(element.videoHeight) || 0
    if (width > 0 && height > 0) {
      element.setAttribute('width', String(width))
      element.setAttribute('height', String(height))
      if (asset?.id) coverRatioCache.set(asset.id, width / height)
    }
    if (bareClip && element.currentTime < BARE_CLIP_FIRST_FRAME_SECONDS) {
      element.currentTime = BARE_CLIP_FIRST_FRAME_SECONDS
    }
  }

  const isHighPriority = priority === 'high'

  return (
    <>
      {imageSrc === '' ? null : (
        <img
          src={imageSrc}
          className="omnimux-assets-card-media"
          alt=""
          loading={isHighPriority ? 'eager' : 'lazy'}
          fetchPriority={isHighPriority ? 'high' : undefined}
          decoding="async"
          width={9}
          height={16}
          onLoad={(event) => {
            const image = event.currentTarget
            if (image.naturalWidth > 0 && image.naturalHeight > 0) {
              image.setAttribute('width', String(image.naturalWidth))
              image.setAttribute('height', String(image.naturalHeight))
              if (asset?.id) {
                coverRatioCache.set(asset.id, image.naturalWidth / image.naturalHeight)
              }
            }
          }}
          onError={handleImageError}
        />
      )}
      {mountClip ? (
        <video
          ref={videoRef}
          className={bareClip ? BARE_PREVIEW_CLASS : PREVIEW_CLASS}
          src={(!bareClip || bareCanLoad) ? cloudMediaUrl(asset.id, 'media', { revision: asset.revision }) : undefined}
          muted
          loop
          playsInline
          preload={bareCanLoad ? 'metadata' : 'none'}
          width={bareClip ? 9 : undefined}
          height={bareClip ? 16 : undefined}
          onLoadedMetadata={handleVideoLoadedMetadata}
          onError={handleVideoError}
        />
      ) : null}
    </>
  )
}

/**
 * One cloud asset card.
 *
 * Three things live on a card: the body, the title under it, and the hover
 * cluster pinned into the top-right corner — 保存到本地, which copies the row
 * into the local library, and 加入会话, which mounts it into the conversation.
 * The save control sits first in the DOM, so it reads to the left of the bubble.
 *
 * The card holds no save state of its own: `saved` and `saving` are handed down
 * by the stage's controller (the same one the preview modal reads), so a row
 * saved from either entry point is marked in both, and the tick survives a
 * re-sort, a sub-category switch or a re-mount of the grid. What the card does
 * own is the 1800ms tick on 加入会话, which is a receipt — not a state.
 *
 * The body follows the row (`cloudCardKind`):
 * - a picture or video gets a thumbnail at the cover's original ratio with one line of title;
 * - a voice gets a tinted colour plate that plays and stops it, with the title and
 *   one line of voice description underneath;
 * - a text row (a description-only document) gets no plate at all — a title over
 *   its description, which is the only thing that distinguishes those rows.
 *
 * Where a click lands decides what happens. On a voice card the plate is the play
 * control, so it claims the click for itself and the rest of the card opens the
 * preview; on every other card the whole card opens the preview. The title is the
 * keyboard route to that preview, which keeps one tab stop per card rather than
 * one per region.
 *
 * The card is also the pointer surface of its own preview: the pointer landing
 * anywhere on it starts the clip, leaving resets it to its first frame, and that
 * is the very area the stylesheet fades the preview in over.
 * @param {{
 *   asset: any,
 *   t: (key: string) => string,
 *   playing: boolean,
 *   onTogglePlay: (asset: any, explicit?: boolean) => void,
 *   onPreview?: (asset: any) => void,
 *   aspect?: string,
 *   autoplaySuppressed?: boolean,
 *   saved?: boolean,
 *   saving?: boolean,
 *   onSave?: (asset: any) => void,
 * }} props
 */
export function CloudAssetCard(props) {
  const { asset, t, playing, onTogglePlay, onPreview, aspect, autoplaySuppressed = false, saved = false, saving = false, saveProgress = null, onSave, onCancelSave, priority = 'auto' } = props
  const [broken, setBroken] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [added, setAdded] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [shareFailed, setShareFailed] = useState(false)
  const addedTimerRef = useRef(/** @type {ReturnType<typeof setTimeout> | null} */ (null))
  // 用户显式接管标记：点击/键盘 toggle 之后，同一次悬停内 hover 副作用把
  // 播放权交还给用户——不得把显式暂停又翻回播放，也不得把显式启动的播放
  // 在指针移出时强行停掉。只在指针再次进入时重置：离开那一次渲染的副作用必须
  // 仍看到「已接管」并跳过，否则用户显式启动的播放会被移出强停。
  const userControlledRef = useRef(false)

  useEffect(() => { setBroken(false) }, [asset.id])
  useEffect(() => () => {
    if (addedTimerRef.current) clearTimeout(addedTimerRef.current)
  }, [])

  const kind = cloudCardKind(asset)
  // Issue #3058：官方音色 preview-only——卡片不渲染保存/会话动作簇，handler
  // 同样早退；播放资格由 preview DTO（verified-file + primary）裁定，
  // 未验证行即使误带 media_url 也不出播放键，DTO-only 已验证行（无 media_url）
  // 照样出播放键——hasMedia 与 legacy playable 门只属于普通资产分支，
  // 官方行误带 meta.playable=false 同样出播放键（ocr-final #3058）。普通资产行为不变。
  const isOfficialVoice = isOfficialVoicePreviewAsset(asset)
  const canSave = permitsCloudAction(asset, 'save')
  const canShare = permitsCloudAction(asset, 'share')
  const canPlay = asset?.mediaType === 'audio'
    && (isOfficialVoice ? isOfficialVoicePreviewPlayable(asset) : asset?.playable !== false && asset?.hasMedia === true)
  const showArt = asset?.hasCover === true || (asset?.hasMedia === true && asset?.mediaType !== 'audio')
  const handleBroken = useCallback(() => { setBroken(true) }, [])
  const togglePlay = useCallback(() => {
    userControlledRef.current = true
    onTogglePlay(asset, true)
  }, [asset, onTogglePlay])
  const openPreview = useCallback(() => { onPreview?.(asset) }, [asset, onPreview])
  /**
   * OCR round2 F4：悬停自动试听后打开详情（点击卡体/卡片或键盘标题），
   * 视图的 stop 清掉 playingId 后，指针仍悬停会让 hover 副作用立刻把
   * toggle 再打回去——详情开着卡片又自动重启试听、与详情音频并播。
   * 详情入口与显式播放键同一接管语义：先标记 user-controlled 再走
   * openPreview；指针再次进入卡片时 hover 入口照常重置该标记。
   * 指针路径由卡片 onMouseDown 标记（先于 click）；键盘路径由卡片上的
   * Enter/Space keydown 侦听器标记（注册序先于 body 的激活 handler）。
   * sol-spec-final：接管只认详情入口与显式播放键——落在保存/会话动作簇上的
   * 按下不算接管，否则「悬停试听 → 点保存/会话 → 移出」会把自动播放留在
   * 卡片上继续播，改变普通音频的旧语义（修复前 mousedown 无差别标记）。
   */
  const cardRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  const markUserControlled = useCallback(() => {
    userControlledRef.current = true
  }, [])
  const markOnCardMouseDown = useCallback((event) => {
    if (event.target?.closest?.('.omnimux-assets-cloud-actions')) return
    markUserControlled()
  }, [markUserControlled])

  useEffect(() => {
    const node = cardRef.current
    if (!node) return undefined
    const markOnActivateKey = (event) => {
      if ((event.key === 'Enter' || event.key === ' ')
        && !event.target?.closest?.('.omnimux-assets-cloud-actions')) {
        markUserControlled()
      }
    }
    node.addEventListener('keydown', markOnActivateKey)
    return () => { node.removeEventListener('keydown', markOnActivateKey) }
  }, [markUserControlled])

  const handleAdd = async (event) => {
    event.stopPropagation()
    // 防御性早退：官方试听样音没有「添加到会话」语义，按钮不渲染之外再拦一手。
    if (!canShare) return
    if (added || sharing) return
    setSharing(true)
    setShareFailed(false)
    const result = await addCloudAssetToConversation(asset, asset.defaultVariant)
    setSharing(false)
    if (!result.ok) {
      setShareFailed(true)
      return
    }
    setAdded(true)
    if (addedTimerRef.current) clearTimeout(addedTimerRef.current)
    addedTimerRef.current = setTimeout(() => { setAdded(false) }, 1800)
  }

  // The save itself belongs to the stage's controller: this only forwards the
  // click, and stops it from reaching the card's own preview handler.
  const handleSave = (event) => {
    event.stopPropagation()
    // 防御性早退：preview-only 用途不进入普通保存链路。
    if (!canSave) return
    if (saved || saving) return
    onSave?.(asset)
  }

  const handleCancelSave = (event) => {
    event.stopPropagation()
    onCancelSave?.(asset)
  }

  // 悬停直接播放试听（音频/角色卡）。
  // autoplaySuppressed（hook 上报：自动播放被拒/候选穷尽）期间不自动重启——
  // 否则 playingId 清空与 hovering 会制造「重试 + 重复提示」循环（OCR #12）。
  //
  // Issue #3875：进入要停留 HOVER_AUDITION_DELAY_MS 才起播。指针从一排卡片上
  // 快速划过时，旧行为会逐张下载 400 KB 级的原声，与正在加载的封面抢带宽；
  // 显式点击播放键仍走 togglePlay，零延迟，不受这个门槛影响。
  //
  // The callback is held in a ref, not in the dependency list. `onTogglePlay`
  // is rebuilt whenever the stage re-renders (`useCloudAudition` returns a fresh
  // object every time), and a dependency on it would restart this effect — and
  // therefore clear the pending timer — on every parent render. A parent that
  // re-renders faster than the delay would then never start the audition at all.
  const togglePlayRef = useRef(onTogglePlay)
  useEffect(() => { togglePlayRef.current = onTogglePlay }, [onTogglePlay])
  useEffect(() => {
    if (!canPlay || userControlledRef.current || autoplaySuppressed) return undefined
    if (hovering && !playing) {
      const timer = setTimeout(() => { togglePlayRef.current(asset) }, HOVER_AUDITION_DELAY_MS)
      return () => { clearTimeout(timer) }
    }
    if (!hovering && playing) {
      togglePlayRef.current(asset)
    }
    return undefined
  }, [hovering, canPlay, playing, asset, autoplaySuppressed])

  // The control sits over the card's top-right corner, so it claims its own
  // pointer event: without that, using it would also open the preview behind it.
  const handlePlayClick = (event) => {
    event.stopPropagation()
    togglePlay()
  }

  const displayName = cleanCloudDisplayText(asset.name)
  const displayDescription = cleanCloudDisplayText(asset.description)
  const addLabel = added ? t('card.addedToConversation') : t('card.addToConversation')
  const saveLabel = saved ? t('card.savedToLocal') : t('card.saveToLocal')
  const previewLabel = `${displayName} ${t('card.view')}`
  // A voice card carries one of five restrained dark washes, picked by row id so
  // it never changes between renders. Other kinds declare no theme.
  const theme = canPlay && !showArt ? cloudAudioTheme(asset.id) : undefined

  return (
    <div
      ref={cardRef}
      className={`omnimux-assets-card omnimux-assets-cloud-card omnimux-assets-cloud-card--${kind}`}
      data-kind={kind}
      data-media-type={asset.mediaType}
      data-theme={theme}
      data-aspect={aspect}
      onMouseEnter={() => {
      userControlledRef.current = false
      setHovering(true)
    }}
      onMouseLeave={() => { setHovering(false) }}
      onMouseDown={markOnCardMouseDown}
      onClick={openPreview}
    >
      {kind === 'text' ? null : (
        <div
          className={canPlay ? PLAYABLE_THUMB_CLASS : THUMB_CLASS}
          role={canPlay ? 'button' : undefined}
          tabIndex={canPlay ? 0 : undefined}
          aria-label={canPlay ? `${displayName} ${playing ? t('cloud.action.pause') : t('cloud.action.play')}` : undefined}
          title={canPlay ? `${displayName} ${playing ? t('cloud.action.pause') : t('cloud.action.play')}` : undefined}
          aria-pressed={canPlay ? (playing ? 'true' : 'false') : undefined}
          onClick={canPlay ? handlePlayClick : undefined}
          onKeyDown={canPlay ? activateRowKeydown(togglePlay) : undefined}
        >
          {showArt ? <CloudTileMedia asset={asset} broken={broken} onBroken={handleBroken} hovering={hovering} priority={priority} /> : null}
          {canPlay ? (
            <span className="omnimux-assets-cloud-play" aria-hidden="true">
              {playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
            </span>
          ) : null}
        </div>
      )}
      {/* 悬停暗化遮罩蒙层（对标图 3） */}
      <div className="omnimux-assets-cloud-card-mask" aria-hidden="true" />
      {canSave || canShare ? (
        <div className="omnimux-assets-cloud-actions">
          {canSave ? <IconButton
            variant="ghost"
            size="sm"
            className="omnimux-assets-cloud-action omnimux-assets-cloud-save"
            aria-label={saveLabel}
            aria-pressed={saved ? 'true' : 'false'}
            title={saveLabel}
            disabled={saved}
            loading={saving}
            onClick={handleSave}
          >
            <StarIcon size={16} filled={saved} />
          </IconButton> : null}
          {canShare ? <IconButton
            variant="ghost"
            size="sm"
            className="omnimux-assets-cloud-action omnimux-assets-cloud-chat"
            aria-label={shareFailed ? t('cloud.share.failed') : addLabel}
            title={shareFailed ? t('cloud.share.failed') : addLabel}
            disabled={added || sharing}
            onClick={handleAdd}
          >
            {added ? <CheckIcon size={16} /> : <ChatIcon size={16} />}
          </IconButton> : null}
        </div>
      ) : null}
      {saving && canSave && typeof onCancelSave === 'function' ? (
        <button /* exempt-ui01: cancel in-flight cloud save */
          type="button"
          className="omnimux-assets-cloud-cancel"
          aria-label={t('cloud.save.cancel')}
          onClick={handleCancelSave}
        >
          {saveProgress?.percent != null ? `${saveProgress.percent}% ` : ''}
          {t('cloud.save.cancel')}
        </button>
      ) : null}
      <div
        className="omnimux-assets-card-body"
        role="button"
        tabIndex={0}
        aria-label={previewLabel}
        onKeyDown={activateRowKeydown(openPreview)}
      >
        <p className="omnimux-assets-card-title" title={displayName}>{displayName}</p>
        {kind === 'media' || displayDescription === '' ? null : (
          <p className="omnimux-assets-cloud-desc" title={displayDescription}>{displayDescription}</p>
        )}
      </div>
    </div>
  )
}
