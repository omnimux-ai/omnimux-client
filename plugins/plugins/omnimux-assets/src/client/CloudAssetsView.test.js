import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CLOUD_AUDIO_THEMES } from './cloud-feed-helpers.js'
import { en, zh } from './locales.js'
import { ASSETS_CSS } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const cardJsx = readFileSync(join(here, 'CloudAssetCard.jsx'), 'utf8')
const viewOnlyJsx = readFileSync(join(here, 'CloudAssetsView.jsx'), 'utf8')
const viewJsx = `${cardJsx}\n${viewOnlyJsx}`
const rowJsx = readFileSync(join(here, 'CloudCategoryRow.jsx'), 'utf8')
const feedJs = readFileSync(join(here, 'use-cloud-assets-feed.js'), 'utf8')
const saveJs = readFileSync(join(here, 'use-cloud-save.js'), 'utf8')
const helpersJs = readFileSync(join(here, 'cloud-feed-helpers.js'), 'utf8')

/**
 * The declaration block of the first rule whose selector matches `selector`,
 * including grouped selector lists.
 * @param {string} css
 * @param {string} selector
 */
function ruleBody(css, selector) {
  const index = css.indexOf(selector)
  if (index === -1) return ''
  const open = css.indexOf('{', index)
  const close = css.indexOf('}', open)
  if (open === -1 || close === -1) return ''
  return css.slice(open + 1, close)
}

/**
 * 二级分类栏属于数据，不属于某一个 Tab。
 *
 * 旧版把二级栏钉死在声音上，其余大类的 sub_categories 只当计数桶用，于是选中别的
 * 大类时那一行写着「全部声音」。现在凡是清单里带非空子分类的大类都展开二级栏，首个
 * Tab 统一是「全部」并带该大类总数；只有最左侧的「全部」不展开。
 */
describe('Cloud second level follows the catalog data', () => {
  it('reads hasSecondLevel from the tabs instead of naming one category', () => {
    assert.doesNotMatch(feedJs, /CLOUD_SUBNAV_CATEGORY/)
    assert.match(feedJs, /const hasSecondLevel = tabs\.hasSecondLevel/)
  })

  it('labels the first chip generically in every category', () => {
    assert.match(viewJsx, /\{row\.id === '' \? t\('cloud\.subnav\.all'\) : cloudCatalogLabel\(row, `cloud\.subcategory\.\$\{row\.id\}`, t\)\}/)
    assert.doesNotMatch(viewJsx, /cloud\.audio\.all/)
    assert.doesNotMatch(viewJsx, /全部声音/)
  })

  it('keeps the generic keys in both dictionaries and drops the audio-only wording', () => {
    assert.equal(zh['cloud.subnav.all'], '全部')
    assert.equal(en['cloud.subnav.all'], 'All')
    assert.equal(zh['cloud.subnav.label'], '二级分类')
    assert.equal(en['cloud.subnav.label'], 'Sub-categories')
    assert.equal(zh['cloud.audio.all'], undefined)
    assert.equal(en['cloud.audio.all'], undefined)
  })

  it('renders the sub-navigation only when the feed reports a second level', () => {
    // 角色 hands its second level to the eight-dimension filter bar, so the chip
    // row is rendered when the feed reports one *and* no filter bar took over.
    assert.match(viewJsx, /const filterBarOwnsSecondLevel = characterFilters\.dimensions\.length > 0/)
    assert.match(viewJsx, /hasSecondLevel && !filterBarOwnsSecondLevel \? \(\n        <div className="omnimux-assets-cloud-subnav"/)
    assert.match(viewJsx, /tabs=\{feed\.tabs\.items\}/)
    assert.match(viewJsx, /hasSecondLevel=\{feed\.hasSecondLevel\}/)
  })

  it('opens every category on 全部', () => {
    assert.match(feedJs, /const \[subCategory, setSubCategory\] = useState\(''\)/)
    assert.match(feedJs, /setCategory\(next\)\n    \/\/ Every category opens on 全部[\s\S]*?setSubCategory\(''\)/)
  })

  it('removes 知识包 and opens the nav on 全部 in both dictionaries', () => {
    assert.equal(zh['cloud.category.all'], '全部')
    assert.equal(en['cloud.category.all'], 'All')
    assert.equal(zh['cloud.category.knowledge'], undefined)
    assert.equal(en['cloud.category.knowledge'], undefined)
    assert.equal(zh['cloud.subcategory.prompt'], undefined)
    assert.equal(en['cloud.subcategory.prompt'], undefined)
    assert.equal(zh['cloud.subcategory.storyboard'], undefined)
    assert.equal(en['cloud.subcategory.storyboard'], undefined)
  })

  it('opens the tab on 全部 and leads the nav with it', () => {
    assert.match(feedJs, /const \{ t, open, defaultCategory = CLOUD_ALL_CATEGORY \} = options/)
    assert.match(feedJs, /return \[allCategoryEntry\(manifest, t\), \.\.\.listed\]/)
    assert.match(feedJs, /if \(manifest === null\) return \[\]/)
    // The chip label comes from the dictionary, never from a hard-coded string.
    assert.match(viewJsx, /\{cloudCatalogLabel\(row, `cloud\.category\.\$\{row\.id\}`, t\)\}/)
  })

  it('names the new 素材 category in both dictionaries', () => {
    assert.equal(zh['cloud.category.material'], '特效素材')
    assert.equal(en['cloud.category.material'], 'Elements')
    assert.equal(zh['cloud.subcategory.green-screen'], '绿幕')
    assert.equal(zh['cloud.subcategory.hook'], '钩子')
    assert.equal(zh['cloud.subcategory.graphic-design'], '平面设计')
    assert.equal(en['cloud.subcategory.graphic-design'], 'Graphic Design')
    assert.equal(zh['cloud.subcategory.illustration'], '商业插画')
    assert.equal(zh['cloud.subcategory.anime'], '动漫分镜')
    assert.equal(zh['cloud.subcategory.concept-art'], '概念艺术')
    assert.equal(zh['cloud.subcategory.female'], '女性角色')
    assert.equal(zh['cloud.subcategory.male'], '男性角色')
    assert.equal(zh['cloud.subcategory.lifestyle'], '生活居家')
    assert.equal(zh['cloud.subcategory.business'], '职场商务')
  })

  it('names the six 场景 shelves in both dictionaries', () => {
    const shelves = [
      ['nature', '自然山水', 'Nature'],
      ['indoor', '生活室内', 'Indoor Living'],
      ['city', '城市街景', 'City Streets'],
      ['travel', '出行车载', 'On the Move'],
      ['creative', '极境奇观', 'Surreal Extremes'],
      ['workplace', '商务办公', 'Workplace'],
    ]
    for (const [id, zhLabel, enLabel] of shelves) {
      assert.equal(zh[`cloud.subcategory.${id}`], zhLabel, id)
      assert.equal(en[`cloud.subcategory.${id}`], enLabel, id)
    }
  })

  it('names the six 风格 shelves in both dictionaries', () => {
    const shelves = [
      ['live-action', '真人影视', 'Live Action'],
      ['anime-2d', '2D 动漫', '2D Anime'],
      ['render-3d', '3D 动画', '3D Render'],
      ['photography', '胶片摄影', 'Photography'],
      ['traditional-art', '国风传统', 'Traditional Art'],
      ['video-tone', '调性氛围', 'Mood & Tone'],
    ]
    for (const [id, zhLabel, enLabel] of shelves) {
      assert.equal(zh[`cloud.subcategory.${id}`], zhLabel, id)
      assert.equal(en[`cloud.subcategory.${id}`], enLabel, id)
    }
  })

  it('names the Loomi shelves in both dictionaries', () => {
    assert.equal(zh['cloud.subcategory.object'], '实物道具')
    assert.equal(en['cloud.subcategory.object'], 'Props & Objects')
    assert.equal(zh['cloud.subcategory.pet'], '萌宠动物')
    assert.equal(en['cloud.subcategory.pet'], 'Pets & Animals')
    assert.equal(zh['cloud.subcategory.clothing'], '服饰穿搭')
    assert.equal(en['cloud.subcategory.clothing'], 'Fashion & Outfits')
    assert.equal(zh['cloud.subcategory.portrait'], '人像写真')
    assert.equal(en['cloud.subcategory.portrait'], 'Portraits')
  })

  it('drops the shelves the catalog no longer has', () => {
    const gone = [
      'note', 'virtual-influencer', 'hook-video', 'prompt', 'storyboard',
      // The collection batches and the format split the new taxonomy replaced.
      'ambience', 'environment', 'meme', 'image-preset',
    ]
    for (const id of gone) {
      assert.equal(zh[`cloud.subcategory.${id}`], undefined, `${id} should be gone from zh`)
      assert.equal(en[`cloud.subcategory.${id}`], undefined, `${id} should be gone from en`)
    }
  })
})

/**
 * 清单与词典必须成套：分片清单里出现的每个分类 / 二级分类，界面上都得有一个中文和
 * 英文标签。少了哪一条，那个 Tab 就会渲染出 `cloud.subcategory.xxx` 这样的原始键。
 */
describe('every shelf in the shipped catalog has a label', () => {
  const manifest = JSON.parse(
    readFileSync(join(here, '..', '..', 'cloud-catalog', 'manifest.json'), 'utf8'),
  )

  it('ships the six categories the nav renders', () => {
    assert.deepEqual(
      manifest.categories.map((row) => row.id),
      ['character', 'scene', 'prop', 'material', 'style', 'audio'],
    )
    for (const category of manifest.categories) {
      assert.equal(typeof zh[`cloud.category.${category.id}`], 'string', `zh ${category.id}`)
      assert.equal(typeof en[`cloud.category.${category.id}`], 'string', `en ${category.id}`)
    }
  })

  it('labels every sub-category the manifest publishes', () => {
    for (const category of manifest.categories) {
      for (const sub of category.sub_categories) {
        // 角色's second level is the eight-dimension filter bar, and this scope is
        // the filter's own handle rather than a chip the nav draws.
        if (sub.id === 'character_filtered') continue
        assert.equal(typeof zh[`cloud.subcategory.${sub.id}`], 'string', `zh ${sub.id}`)
        assert.equal(typeof en[`cloud.subcategory.${sub.id}`], 'string', `en ${sub.id}`)
      }
    }
  })
})

/**
 * 文本类卡片：没有封面、也没有可播媒体，只有一段描述。旧版给它们画一块 4:3 的灰色
 * 占位图加一个文档图标，标题和描述被挤成一行省略。这类卡片现在直接是「标题 2 行、
 * 描述 4 行」的阅读版式，没有占位图。
 */
describe('Cloud text card renders the text, not a placeholder plate', () => {
  it('branches the card body on the row kind', () => {
    // 导入行现在也带上取图阶梯的两个纯函数（#3879）。
    assert.match(viewJsx, /import \{ cleanCloudDisplayText, cloudAudioTheme, cloudCardKind, coverLadderOf, isOfficialVoicePreviewAsset, isOfficialVoicePreviewPlayable, nextLadderStep, permitsCloudAction \} from '\.\/cloud-feed-helpers\.js'/)
    assert.match(viewJsx, /const kind = cloudCardKind\(asset\)/)
    assert.match(viewJsx, /className=\{`omnimux-assets-card omnimux-assets-cloud-card omnimux-assets-cloud-card--\$\{kind\}`\}/)
    assert.match(viewJsx, /data-kind=\{kind\}/)
  })

  it('mounts no media plate and requests no image for a text row', () => {
    assert.match(viewJsx, /\{kind === 'text' \? null : \(/)
    assert.match(viewJsx, /<CloudTileMedia asset=\{asset\} broken=\{broken\} onBroken=\{handleBroken\} hovering=\{hovering\} priority=\{priority\} \/>/)
  })

  it('shows the description on text and voice rows only', () => {
    assert.match(viewJsx, /\{kind === 'media' \|\| displayDescription === '' \? null : \(/)
    assert.match(viewJsx, /<p className="omnimux-assets-cloud-desc" title=\{displayDescription\}>\{displayDescription\}<\/p>/)
    assert.doesNotMatch(viewJsx, /showsDescription/)
  })

  it('lays the text card out as a 2-line title over a 4-line description', () => {
    const title = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-card--text .omnimux-assets-card-title')
    assert.match(title, /font-size: 14px/)
    assert.match(title, /font-weight: 600/)
    assert.match(title, /-webkit-line-clamp: 2/)
    assert.match(title, /white-space: normal/)
    // The one hover plate is 28px, 8px from the edge: the title keeps clear of it
    // instead of running underneath.
    assert.match(title, /padding-right: 32px/)

    const desc = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-card--text .omnimux-assets-cloud-desc')
    assert.match(desc, /-webkit-line-clamp: 4/)
  })

  it('gives a text card no thumbnail rule at all', () => {
    assert.doesNotMatch(ASSETS_CSS, /\.omnimux-assets-cloud-card--text[^{]*\.omnimux-assets-cloud-thumb/)
    const body = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-card--text .omnimux-assets-card-body')
    assert.match(body, /flex: 1/)
    assert.match(body, /padding: 14px/)
  })
})

/**
 * 图片类卡片（角色 / 场景 / 道具 / 素材 / 风格）：缩略图加一行标题，没有别的。
 */
describe('Cloud picture card is a thumbnail and one line of title', () => {
  it('lets the media thumbnail follow the cover ratio instead of a fixed crop height', () => {
    const body = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-card--media .omnimux-assets-cloud-thumb')
    assert.match(body, /height:\s*auto/)
    assert.doesNotMatch(body, /height:\s*164px/)
    assert.match(ASSETS_CSS, /\.omnimux-assets-card-media\s*\{[^}]*height:\s*auto/)
    assert.doesNotMatch(ASSETS_CSS, /\.omnimux-assets-card-media\s*\{[^}]*object-fit:\s*cover/)
  })

  it('keeps the picture title to one line', () => {
    const title = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-card--media .omnimux-assets-card-title')
    assert.match(title, /white-space: nowrap/)
    assert.match(title, /text-overflow: ellipsis/)
  })

  it('leaves no per-media-type aspect-ratio rule behind', () => {
    assert.doesNotMatch(ASSETS_CSS, /data-media-type="(video|image|document|other)"\] \.omnimux-assets-cloud-thumb/)
  })
})

/**
 * 带立绘的语音角色卡：立绘是门面，播放键浮在立绘上。
 *
 * 这类行的素材是语音样本（`mediaUrl` 指向 wav），早先按媒体类型直接判成纯语音卡，
 * 立绘根本没进入渲染路径，整屏角色卡就只剩色板和播放键。
 */
describe('Cloud avatar card paints the portrait under its play control', () => {
  it('decides the artwork by the cover, not by the playable media type', () => {
    assert.match(viewJsx, /const showArt = asset\?\.hasCover === true \|\| \(asset\?\.hasMedia === true && asset\?\.mediaType !== 'audio'\)/)
  })

  it('mounts the tile from that flag, so a playable row can still show its portrait', () => {
    assert.match(viewJsx, /\{showArt \? <CloudTileMedia asset=\{asset\} broken=\{broken\} onBroken=\{handleBroken\} hovering=\{hovering\} priority=\{priority\} \/> : null\}/)
    assert.doesNotMatch(viewJsx, /\{canPlay \? null : <CloudTileMedia/)
  })

  it('keeps one play control on the same row', () => {
    assert.match(viewJsx, /\{canPlay \? \(/)
    assert.match(viewJsx, /className="omnimux-assets-cloud-play"/)
  })

  it('paints a voice wash only when there is no portrait to cover it', () => {
    assert.match(viewJsx, /const theme = canPlay && !showArt \? cloudAudioTheme\(asset\.id\) : undefined/)
  })
})

/**
 * 视频卡片不再退化成灰底图标。
 *
 * 旧版把「封面失败」当成「再拿原始文件当图片试一次」，对视频来说那是一个 mp4，浏览器
 * 永远画不出来：请求失败 → 整行标记为破损 → 连底层已经就绪的 <video> 预览一起被销毁，
 * 于是用户看到的是一张灰底加小图标的卡片。现在 <img> 只指向图片，没有封面的片段让首帧
 * 当卡片正面；悬停播放的开关也从卡片（不是组件内部）传下去，鼠标移入即播、移开即停。
 */
describe('Cloud video tile keeps its own frame and plays on hover', () => {
  it('binds the pointer surface on the card and hands it down to the tile', () => {
    assert.match(viewJsx, /const \[hovering, setHovering\] = useState\(false\)/)
    assert.match(viewJsx, /onMouseEnter=\{\(\) => \{\n      userControlledRef\.current = false\n      setHovering\(true\)\n    \}\}/)
    assert.match(viewJsx, /onMouseLeave=\{\(\) => \{ setHovering\(false\) \}\}/)
    assert.match(viewJsx, /\{showArt \? <CloudTileMedia asset=\{asset\} broken=\{broken\} onBroken=\{handleBroken\} hovering=\{hovering\} priority=\{priority\} \/> : null\}/)
    // The one effect that turns the pointer state into playback.
    assert.match(viewJsx, /if \(hovering\) \{\n      void element\.play\(\)\.catch/)
    assert.match(viewJsx, /element\.pause\(\)/)
    assert.match(viewJsx, /element\.currentTime = bareClip \? BARE_CLIP_FIRST_FRAME_SECONDS : 0/)
  })

  it('never points the image at a clip', () => {
    assert.doesNotMatch(viewJsx, /retriedWithMedia/)
    assert.doesNotMatch(viewJsx, /cloudMediaUrl\(asset\.id, wantsCover \? 'cover' : 'media'\)/)
    // image 行也走同一阶梯，只是末档是 which=media（#3879：不再绕过缩略图）。
    // 顺序由 `coverLadderOf` 持有，行为断言在 cloud-feed-helpers.test.js。
    assert.match(viewJsx, /const ladder = coverLadderOf\(asset, cloudMediaUrl\)/)
    assert.match(viewJsx, /const imageSrc = ladder\[srcStep\] \?\? ''/)
  })

  it('gives a poster-less clip the face of the tile and gates its loading by viewport and queue', () => {
    assert.match(viewJsx, /const showClip = hasClip && \(isVideo \|\| !asset\.revision && imageSrc === ''\)/)
    assert.match(viewJsx, /const bareClip = showClip && imageSrc === ''/)
    assert.match(viewJsx, /const mountClip = bareClip && !asset\.revision \|\| \(showClip && hovering\)/)
    assert.match(viewJsx, /const bareCanLoad = bareClip && bareSlotReady/)
    assert.match(viewJsx, /className=\{bareClip \? BARE_PREVIEW_CLASS : PREVIEW_CLASS\}/)
    assert.match(viewJsx, /preload=\{bareCanLoad \? 'metadata' : 'none'\}/)
    assert.match(viewJsx, /onLoadedMetadata=\{handleVideoLoadedMetadata\}/)
    assert.match(viewJsx, /BARE_CLIP_FIRST_FRAME_SECONDS/)
    const bareRule = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-preview--bare')
    assert.match(bareRule, /position:\s*static/)
    assert.match(bareRule, /opacity: 1/)
  })

  it('falls back to the type icon only when nothing is left to draw', () => {
    // 取图是一条阶梯（缩略图 → 原图 → Host 路由，见 #3875/#3879）：失败先逐级降档，
    // 只有走到尽头才交给片段或类型图标兜底。落到哪由 `nextLadderStep` 决定，
    // 其行为断言在 cloud-feed-helpers.test.js。
    assert.match(viewJsx, /const next = nextLadderStep\(\{ ladder, step: srcStep, mediaType: asset\.mediaType, hasClip \}\)/)
    assert.match(viewJsx, /if \(next\.kind === 'advance'\) \{/)
    assert.match(viewJsx, /if \(next\.kind === 'hand-over-to-clip'\) setSrcStep\(ladder\.length\)\n    else onBroken\(\)/)
    assert.match(viewJsx, /if \(bareClip\) onBroken\(\)/)
  })
})

/**
 * 声音类卡片（配音 / 音效 / 背景音）：一块暗调微彩底板，正中间一个居中的播放/暂停键，
 * 点一下即播即停；下面标题加一句音色描述，没有底部大按钮条。
 *
 * 底板上不画任何波形竖条：几十张音色卡片同时出现细密竖线会变成视觉噪点，行与行的
 * 区别只交给颜色本身。
 */
describe('Cloud voice card plays from its colour plate', () => {
  it('makes the colour plate the play control', () => {
    // 官方音色的资格由 preview DTO（verified-file + primary）裁定，不再要求
    // hasMedia 前置——DTO-only 行也有播放键；legacy playable 门只作用于普通资产，
    // 官方行即使误带 meta.playable=false 也照样出播放键（ocr-final #3058）。
    assert.match(viewJsx, /const canPlay = asset\?\.mediaType === 'audio'\n?\s*&& \(isOfficialVoice \? isOfficialVoicePreviewPlayable\(asset\) : asset\?\.playable !== false && asset\?\.hasMedia === true\)/)
    assert.match(viewJsx, /role=\{canPlay \? 'button' : undefined\}/)
    assert.match(viewJsx, /aria-pressed=\{canPlay \? \(playing \? 'true' : 'false'\) : undefined\}/)
    assert.match(viewJsx, /onKeyDown=\{canPlay \? activateRowKeydown\(togglePlay\) : undefined\}/)
    assert.match(viewJsx, /onClick=\{canPlay \? handlePlayClick : undefined\}/)
    assert.match(viewJsx, /<PauseIcon size=\{16\} \/>/)
    assert.match(viewJsx, /<PlayIcon size=\{16\} \/>/)
  })

  it('draws no waveform bars anywhere in the card or the stylesheet', () => {
    assert.doesNotMatch(viewJsx, /waveBars|CloudWaveform|WAVE_BAR_COUNT/)
    assert.doesNotMatch(viewJsx, /cloud-wave/)
    assert.doesNotMatch(ASSETS_CSS, /omnimux-assets-cloud-wave/)
    assert.doesNotMatch(ASSETS_CSS, /cloud-wave-bar/)
  })

  it('centres one play control instead of a strip of bars', () => {
    const play = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-play {')
    assert.match(play, /position: absolute/)
    assert.match(play, /top: 50%/)
    assert.match(play, /left: 50%/)
    assert.match(play, /transform: translate\(-50%, -50%\)/)
    assert.match(play, /border-radius: 999px/)
    assert.match(play, /pointer-events: none/)
  })

  it('stops the plate from swallowing the row preview click', () => {
    assert.match(viewJsx, /const handlePlayClick = \(event\) => \{\n    event\.stopPropagation\(\)\n    togglePlay\(\)\n  \}/)
  })

  it('carries one of the five restrained dark washes, chosen from the row id', () => {
    assert.match(viewJsx, /const theme = canPlay && !showArt \? cloudAudioTheme\(asset\.id\) : undefined/)
    assert.match(viewJsx, /data-theme=\{theme\}/)

    const plate = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-card--audio .omnimux-assets-cloud-thumb')
    assert.match(plate, /height: 112px/)
    // The wash is an overlay on the official token, not a replacement for it.
    assert.match(plate, /background-color: var\(--dsw-alias-bg-layer-2\)/)
    assert.match(plate, /background-image: linear-gradient/)

    assert.equal(CLOUD_AUDIO_THEMES.length, 5)
    for (const theme of CLOUD_AUDIO_THEMES) {
      const rule = ruleBody(ASSETS_CSS, `.omnimux-assets-cloud-card--audio[data-theme="${theme}"]`)
      assert.match(rule, /background-image: linear-gradient/, `${theme} needs its own wash`)
    }
  })

  it('lets an explicit toggle own the card until the pointer comes back (#2989, #3002)', () => {
    // 点击/键盘 toggle 是用户显式接管：同一次悬停内 hover 副作用不得把
    // 暂停又翻回播放，也不得把用户显式启动的播放在移出时强行停掉。
    // 标记只在 mouseenter 重置；mouseleave 重置会让离开那次渲染的副作用把播放停掉。
    // 显式动作同时向 hook 传递 explicit=true（解除 autoplay 抑制，OCR #12）。
    assert.match(viewJsx, /const userControlledRef = useRef\(false\)/)
    assert.match(viewJsx, /const togglePlay = useCallback\(\(\) => \{\n    userControlledRef\.current = true\n    onTogglePlay\(asset, true\)\n  \}/)
    assert.match(viewJsx, /onMouseEnter=\{\(\) => \{\n      userControlledRef\.current = false\n      setHovering\(true\)\n    \}\}/)
    assert.match(viewJsx, /onMouseLeave=\{\(\) => \{ setHovering\(false\) \}\}/)
    // OCR #12：autoplaySuppressed 同样挡下悬停副作用的自动重启。
    assert.match(viewJsx, /if \(!canPlay \|\| userControlledRef\.current \|\| autoplaySuppressed\) return/)
  })

  it('keeps the voice description to one line and no labelled bottom bar', () => {
    const desc = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-desc {')
    assert.match(desc, /-webkit-line-clamp: 1/)
    assert.doesNotMatch(viewJsx, /<Badge\b/)
    assert.doesNotMatch(viewJsx, /mediaLabelOf/)
    assert.doesNotMatch(viewJsx, /omnimux-assets-cloud-tags?["'\s]/)
    assert.doesNotMatch(viewJsx, /omnimux-assets-overlay-btn/)
    assert.match(viewJsx, /className="omnimux-assets-cloud-actions"/)
  })
})

/**
 * 卡片右上角的悬停控件簇：保存到本地（左）与加入对话（右）。两个控件共享一块中性
 * 底板，簇内不再有第三种入口。
 */
describe('Cloud card hover cluster holds the two product actions', () => {
  const actions = ruleBody(ASSETS_CSS, '.omnimux-assets-cloud-actions {')

  it('positions the control absolutely in the corner, above the card body', () => {
    assert.match(actions, /position: absolute/)
    assert.match(actions, /top: 8px/)
    assert.match(actions, /right: 8px/)
    assert.match(actions, /z-index: 5/)
  })

  it('mounts a card into the conversation through the shared attachment path', () => {
    assert.match(viewJsx, /import \{ addCloudAssetToConversation \} from '\.\/add-to-chat\.js'/)
    assert.match(viewJsx, /await addCloudAssetToConversation\(asset, asset\.defaultVariant\)/)
    assert.match(viewJsx, /<ChatIcon size=\{16\} \/>/)
    assert.match(viewJsx, /t\('card\.addToConversation'\)/)
    assert.match(viewJsx, /className="omnimux-assets-cloud-action omnimux-assets-cloud-chat"/)
    assert.match(viewJsx, /title=\{shareFailed \? t\('cloud\.share\.failed'\) : addLabel\}/)
  })

  it('renders the save plate left of the bubble and nothing else in that corner', () => {
    const start = viewJsx.indexOf('className="omnimux-assets-cloud-actions"')
    const end = viewJsx.indexOf('className="omnimux-assets-card-body"', start)
    const cluster = viewJsx.slice(start, end)
    assert.equal((cluster.match(/<IconButton/g) ?? []).length, 2)
    assert.ok(cluster.indexOf('omnimux-assets-cloud-save') < cluster.indexOf('omnimux-assets-cloud-chat'))
    assert.match(cluster, /<StarIcon size=\{16\} filled=\{saved\} \/>/)
    assert.match(cluster, /aria-pressed=\{saved \? 'true' : 'false'\}/)
    assert.match(cluster, /<ChatIcon size=\{16\} \/>/)
    // 上限声明：簇内恰好两个控件，且不写死任何可见中文（文案一律经 t() 解析）。
    assert.equal((cluster.match(/<IconButton/g) ?? []).length, 2)
    assert.equal((cluster.match(/>[^<>{}]*[\u4e00-\u9fa5][^<>{}]*</g) ?? []).length, 0)
  })

  it('adds the save control to the card without moving the request out of the controller', () => {
    // 正向：保存控件确实在卡片上，并且读的是注入进来的读面。
    assert.match(viewJsx, /omnimux-assets-cloud-action omnimux-assets-cloud-save/)
    assert.match(viewJsx, /const handleSave/)
    assert.match(viewJsx, /<StarIcon size=\{16\} filled=\{saved\} \/>/)
    assert.match(viewJsx, /savedIds/)
    assert.match(viewJsx, /savingIds/)
    assert.match(ASSETS_CSS, /\.omnimux-assets-cloud-card \.omnimux-assets-cloud-action/)
    // 负向：卡片不得直连传输层，不得复用弹窗的加号字形，不得自持已保存状态。
    assert.doesNotMatch(viewJsx, /PlusIcon/)
    assert.doesNotMatch(viewJsx, /data-saved/)
    assert.doesNotMatch(viewJsx, /localStorage/)
    assert.doesNotMatch(viewJsx, /saveCloudAssetToLocal/)
    assert.doesNotMatch(viewJsx, /cloudSaveToLocal/)
    assert.doesNotMatch(viewJsx, /\bfetch\(/)
    assert.doesNotMatch(feedJs, /useCloudSave/)
    assert.doesNotMatch(feedJs, /saveToLocal/)
    // 底板上只有共享类；save 钩子即便出现，也不得长成第二个 save 类名分支。
    assert.deepEqual(
      (ASSETS_CSS.match(/omnimux-assets-cloud-save[\w-]*/g) ?? []).filter((name) => name !== 'omnimux-assets-cloud-save'),
      [],
    )
  })

  it('keeps the retired save keys dead and the card save keys live', () => {
    assert.equal(zh['cloud.action.save'], undefined)
    assert.equal(zh['cloud.action.saved'], undefined)
    assert.equal(zh['cloud.save.saved'], undefined)
    assert.equal(en['cloud.action.save'], undefined)
    assert.equal(en['cloud.action.saved'], undefined)
    assert.equal(en['cloud.save.saved'], undefined)
    assert.equal(zh['card.saveToLocal'], '收藏到本地')
    assert.equal(en['card.saveToLocal'], 'Save to local')
    assert.equal(zh['card.savedToLocal'], '已收藏')
    assert.equal(en['card.savedToLocal'], 'Saved')
    assert.equal(typeof zh['error.saveFailed'], 'string')
    assert.equal(typeof en['error.saveFailed'], 'string')
  })

  it('points the shared save notice at a cloud-scoped key', () => {
    // The cards and the preview modal save through one controller, so the notice
    // must not be worded as a modal-only action.
    assert.match(saveJs, /t\('cloud\.save\.notice'\)/)
    assert.match(saveJs, /formatSavedNoticeText/)
    assert.match(saveJs, /import \{ saveCloudAssetToLocal \} from '\.\/cloud-save\.js'/)
    assert.ok(zh['cloud.save.notice'].includes('{name}') && zh['cloud.save.notice'].includes('{category}'))
    assert.ok(en['cloud.save.notice'].includes('{name}') && en['cloud.save.notice'].includes('{category}'))
    assert.equal(zh['cloud.save.view'], '查看')
    assert.equal(en['cloud.save.view'], 'View')
    assert.equal(zh['modal.saveToLocal'], '收藏到本地')
    // 失败文案只有一个出口：宿主 message 与错误码都不许进 DOM。
    assert.match(saveJs, /setToast\(\{ id: nextToastId\(\), kind: 'error', text: t\('error\.saveFailed'\), asset: null \}\)/)
    assert.doesNotMatch(saveJs, /text:\s*String\(result\.error\)/)
    assert.doesNotMatch(saveJs, /errText\(caught\)/)
  })

  it('inverts both corner plates on hover, with no brand hue anywhere in the cluster', () => {
    // Bounded at the description rule: everything above it is the fixed dark media
    // plate, which is exempted, while these controls are chrome and are not.
    const plates = ASSETS_CSS.slice(
      ASSETS_CSS.indexOf('.omnimux-assets-cloud-card .omnimux-assets-cloud-action'),
      ASSETS_CSS.indexOf('.omnimux-assets-cloud-desc {'),
    )
    assert.ok(plates.length > 0, 'the shared plate slice must not be empty')
    assert.match(plates, /background: var\(--dsw-alias-bg-layer-2\)/)
    assert.match(plates, /transition: opacity/)
    assert.match(plates, /background: var\(--dsw-alias-label-primary\)/)
    assert.match(plates, /color: var\(--dsw-alias-label-primary-foreground\)/)
    assert.doesNotMatch(plates, /brand-primary|interactive-bg-hover-accent/)
    assert.doesNotMatch(plates, /#[0-9a-fA-F]{3,8}\b/)
    assert.doesNotMatch(plates, /rgba\(/)
    // 两键同源同触发：hover 与 focus-within 缺一，键盘可达性就退化。
    assert.match(plates, /\.omnimux-assets-cloud-card:hover \.omnimux-assets-cloud-action/)
    assert.match(plates, /\.omnimux-assets-cloud-card:focus-within \.omnimux-assets-cloud-action/)
    // 共享类之外，save 钩子不得单独复写底板色值。
    assert.doesNotMatch(plates, /\.omnimux-assets-cloud-save[^{]*\{[^}]*background/)
  })
})

describe('Cloud card opens the preview', () => {
  it('opens the row preview from the card and from its body', () => {
    assert.match(viewJsx, /const openPreview = useCallback\(\(\) => \{ onPreview\?\.\(asset\) \}, \[asset, onPreview\]\)/)
    assert.match(viewJsx, /onClick=\{openPreview\}/)
    assert.match(viewJsx, /aria-label=\{previewLabel\}/)
    assert.match(viewJsx, /onKeyDown=\{activateRowKeydown\(openPreview\)\}/)
    assert.match(viewJsx, /const previewLabel = `\$\{displayName\} \$\{t\('card\.view'\)\}`/)
  })

  it('hands the preview handler down from the view to every card', () => {
    assert.match(viewJsx, /const \{ t, open = true, onPreview, savedIds = NO_IDS, savingIds = NO_IDS, onSave \} = props/)
    assert.match(viewJsx, /useCloudAssetsFeed\(\{ t, open/)
    assert.match(viewJsx, /onPreview=\{handleOpenPreview\}/)
  })

  it('hands the save state to the card in both grid forms', () => {
    assert.match(viewJsx, /saved=\{isCloudAssetSaved\(savedIds, asset\)\}/)
    assert.match(viewJsx, /saving=\{savingIds\.has\(cloudSaveKey\(asset\)\)\}/)
    assert.match(viewJsx, /<CloudCategoryRow[\s\S]*?savedIds=\{savedIds\}[\s\S]*?savingIds=\{savingIds\}[\s\S]*?onSave=\{onSave\}/)
    assert.match(rowJsx, /saved=\{isCloudAssetSaved\(savedIds, asset\)\}/)
    assert.match(rowJsx, /saving=\{savingIds\.has\(cloudSaveKey\(asset\)\)\}/)
  })

  it('routes the card control through the injected controller, never the transport', () => {
    assert.match(viewJsx, /const handleSave = \(event\) => \{[\s\S]*?event\.stopPropagation\(\)[\s\S]*?onSave\?\.\(asset\)/)
    assert.doesNotMatch(viewJsx, /saveCloudAssetToLocal|cloudSaveToLocal|\bfetch\(/)
  })

  it('exposes saving and saved as separate, observable states without a data-* channel', () => {
    const start = viewJsx.indexOf('className="omnimux-assets-cloud-actions"')
    const end = viewJsx.indexOf('className="omnimux-assets-card-body"', start)
    const cluster = viewJsx.slice(start, end)
    // 忙态由 IconButton 原生 loading 转出 aria-busy 与 spinner，卡片不自己写。
    assert.match(cluster, /loading=\{saving\}/)
    assert.match(cluster, /disabled=\{saved\}/)
    assert.match(cluster, /aria-label=\{saveLabel\}/)
    assert.match(cluster, /title=\{saveLabel\}/)
    assert.doesNotMatch(cluster, /aria-busy/)
    assert.doesNotMatch(cluster, /data-state|data-saved/)
  })

  it('swaps the glyph and the label when the row is saved', () => {
    assert.match(viewJsx, /saved \? t\('card\.savedToLocal'\) : t\('card\.saveToLocal'\)/)
    assert.match(viewJsx, /<StarIcon size=\{16\} filled=\{saved\} \/>/)
    assert.match(viewJsx, /aria-pressed=\{saved \? 'true' : 'false'\}/)
    assert.match(viewOnlyJsx, /import \{ Button, EmptyState \} from 'dsh-ui-kit'/)
    assert.match(cardJsx, /import \{ IconButton \} from 'dsh-ui-kit'/)
    assert.match(viewJsx, /StarIcon,[\s\S]*from '\.\/icons\.jsx'/)
  })

  it('keeps the corner cluster bounded to the two product actions', () => {
    const start = viewJsx.indexOf('className="omnimux-assets-cloud-actions"')
    const end = viewJsx.indexOf('className="omnimux-assets-card-body"', start)
    const cluster = viewJsx.slice(start, end)
    assert.equal((cluster.match(/<IconButton/g) ?? []).length, 2)
  })
})

describe('Cloud chrome stays neutral', () => {
  it('inks the selected chip with the label colour and inverts the label on it', () => {
    const selected = ASSETS_CSS.slice(ASSETS_CSS.indexOf('.omnimux-assets-cloud-chip[aria-pressed="true"]'))
    assert.match(selected, /background: var\(--dsw-alias-interactive-bg-active/)
    assert.match(selected, /color: var\(--dsw-alias-label-primary/)
    assert.doesNotMatch(selected.slice(0, selected.indexOf('}')), /brand-primary|interactive-bg-hover-accent/)
  })

  it('inverts the shared plate on its own hover', () => {
    const hover = ASSETS_CSS.slice(ASSETS_CSS.indexOf('.omnimux-assets-cloud-action:hover'))
    assert.match(hover, /background: var\(--dsw-alias-label-primary\)/)
    assert.match(hover, /color: var\(--dsw-alias-label-primary-foreground\)/)
  })

  it('leaves no orphaned tag styling behind', () => {
    assert.doesNotMatch(ASSETS_CSS, /\.omnimux-assets-cloud-tag\b/)
  })
})

/**
 * 角色的八维筛选栏：一排药丸，点开是自己的选项清单，每项带条数，选中有高亮，
 * 有筛选时才出现「重置筛选」。它只属于角色，其他大类的二级分类行原样保留。
 */
describe('Cloud character filter bar', () => {
  /** @param {string} selector */
  const ruleOf = (selector) => {
    const start = ASSETS_CSS.indexOf(selector)
    assert.notEqual(start, -1, `${selector} must exist`)
    return ASSETS_CSS.slice(start, ASSETS_CSS.indexOf('}', start))
  }

  it('renders one pill per catalog dimension, in the catalog order', () => {
    assert.match(viewJsx, /const CloudDimensionBar = \(props\)|function CloudDimensionBar\(props\)/)
    assert.match(viewJsx, /\{dimensions\.map\(\(dimension\) => \(\n        <CloudDimensionFilter/)
    assert.match(viewJsx, /const \{ t, dimensions, filters, active, onSelect, onReset \} = props/)
  })

  it('shows the value in the pill label once a dimension is narrowed', () => {
    assert.match(viewJsx, /const label = dimensionLabelOf\(\{ t, dimension, value \}\)/)
    assert.match(viewJsx, /<span className="omnimux-assets-cloud-dimension-label">\{label\}<\/span>/)
  })

  it('mounts the option list only while the pill is open, and closes it on outside input', () => {
    assert.match(viewJsx, /const \[open, setOpen\] = useState\(false\)/)
    assert.match(viewJsx, /\{open \? \(\n        <div className="omnimux-assets-cloud-dimension-menu"/)
    assert.match(viewJsx, /if \(node && !node\.contains\(event\.target\)\) setOpen\(false\)/)
    assert.match(viewJsx, /document\.removeEventListener\('mousedown', onPointerDown\)/)
  })

  it('carries the row count on 全部 and on every option', () => {
    assert.match(viewJsx, /\{renderOption\(\{ value: '', total: dimension\.total \}\)\}/)
    assert.match(viewJsx, /\{dimension\.options\.map\(\(option\) => renderOption\(option\)\)\}/)
    assert.match(viewJsx, /<span className="omnimux-assets-cloud-count">\{option\.total\}<\/span>/)
  })

  it('marks the chosen option as pressed, and nothing else', () => {
    assert.match(viewJsx, /aria-pressed=\{option\.value === value \? 'true' : 'false'\}/)
  })

  it('offers one reset control, and only while a dimension is narrowed', () => {
    assert.match(viewJsx, /\{active > 0 \? \(/)
    assert.match(viewJsx, /className="omnimux-assets-cloud-dimension-reset"/)
    assert.match(viewJsx, /\{t\('dim\.reset'\)\}/)
    assert.match(viewJsx, /onResetDimensions=\{feed\.resetDimensions\}/)
  })

  it('replaces the sub-category row for 角色 and leaves it for every other category', () => {
    assert.match(viewJsx, /const filterBarOwnsSecondLevel = characterFilters\.dimensions\.length > 0/)
    assert.match(viewJsx, /<CloudDimensionBar\n        t=\{t\}/)
    assert.match(viewJsx, /characterFilters=\{feed\.characterFilters\}/)
  })

  it('paints the bar with label tokens only: no brand hue, no literal colour', () => {
    const bar = ASSETS_CSS.slice(
      ASSETS_CSS.indexOf('.omnimux-assets-cloud-dimensions {'),
      ASSETS_CSS.indexOf('.omnimux-assets-cloud-scroll {'),
    )
    assert.match(bar, /border-radius: 999px/)
    assert.match(bar, /background: var\(--dsw-alias-label-primary\)/)
    assert.match(bar, /color: var\(--dsw-alias-label-primary-foreground\)/)
    assert.match(bar, /background: var\(--dsw-alias-bg-layer-2\)/)
    assert.doesNotMatch(bar, /brand-primary/)
    assert.doesNotMatch(bar, /#[0-9a-fA-F]{3,8}\b/)
    assert.doesNotMatch(bar, /rgba?\(/)
  })

  it('stacks the option list above the grid instead of inside its flow', () => {
    const menu = ruleOf('.omnimux-assets-cloud-dimension-menu {')
    assert.match(menu, /position: absolute/)
    assert.match(menu, /top: calc\(100% \+ 6px\)/)
    assert.match(menu, /z-index: 20/)
    assert.match(menu, /max-height: 264px/)
    assert.match(menu, /overflow-y: auto/)
  })

  it('turns the caret to point at the open list, and inverts it on a selected pill', () => {
    const caret = ruleOf('.omnimux-assets-cloud-dimension-caret {')
    assert.match(caret, /transform: rotate\(90deg\)/)
    assert.match(caret, /var\(--dsw-alias-label-tertiary\)/)
    assert.match(ruleOf('.omnimux-assets-cloud-dimension-btn[aria-expanded="true"]'), /rotate\(-90deg\)/)
    assert.match(ruleOf('.omnimux-assets-cloud-dimension-btn[aria-pressed="true"] .omnimux-assets-cloud-dimension-caret'), /color: inherit/)
  })

  it('names the empty result after the filter that caused it', () => {
    assert.match(viewJsx, /const filtered = feed\.characterFilters\.active > 0/)
    assert.match(viewJsx, /t\('dim\.empty\.title'\)/)
    assert.equal(zh['dim.empty.title'], '没有符合这组条件的角色')
  })
})

/**
 * Issue #3058：官方音色 preview-only 动作边界。
 * purpose='official-voice-preview' 的卡片不渲染保存/会话动作簇，handler 也不
 * 执行保存或会话投递；播放资格由 preview.state 裁定而非 hasMedia 推导。
 * 普通资产动作不变——断言不删既有契约，只追加该用途的硬规则。
 */
describe('Official voice preview action boundary (Issue #3058)', () => {
  it('reads purpose from the normalized row, never the display name or id', () => {
    assert.match(viewJsx, /isOfficialVoicePreviewAsset\(asset\)/)
    assert.match(helpersJs, /preview\?\.purpose === OFFICIAL_VOICE_PREVIEW_PURPOSE/)
    // No name/id blacklists: purpose comes only from the DTO.
    assert.doesNotMatch(viewJsx, /asset\.name\.includes\('official'\)/)
    assert.doesNotMatch(viewJsx, /VOICE_ID_BLACKLIST|VOICEOVER_IDS/)
  })

  it('hides the whole save/chat action cluster for every official voice preview row', () => {
    // The cluster renders only for rows that are NOT official voice previews.
    assert.match(viewJsx, /canSave \|\| canShare \? \(/)
  })

  it('guards both handlers so a stray call cannot save or deliver the row', () => {
    assert.match(viewJsx, /const handleAdd = async \(event\) => \{[\s\S]{0,300}if \(!canShare\) return/)
    assert.match(viewJsx, /const handleSave = \(event\) => \{[\s\S]{0,300}if \(!canSave\) return/)
  })

  it('lets preview.state arbitrate play eligibility, not hasMedia alone', () => {
    assert.match(viewJsx, /isOfficialVoicePreviewPlayable\(asset\)/)
    assert.match(viewJsx, /canPlay[\s\S]{0,300}isOfficialVoicePreviewPlayable\(asset\)/)
    // OCR #11：官方行不再被 hasMedia 前置阻断；hasMedia 只属于普通资产分支。
    // ocr-final #3058：legacy playable 门同样只属于普通分支，官方行只看 DTO。
    assert.match(viewJsx, /isOfficialVoice \? isOfficialVoicePreviewPlayable\(asset\) : asset\?\.playable !== false && asset\?\.hasMedia === true/)
  })

  it('suppresses hover auto-restart after an autoplay denial until an explicit action (OCR #12)', () => {
    // hook 上报 suppressedIds；卡片悬停副作用在被抑制的资产上不再自动 toggle，
    // 显式点击则带 explicit 标记解除抑制。不是「清 playingId 又 auto-hover」的旧循环。
    assert.match(feedJs, /suppressedIds/)
    assert.match(feedJs, /markSuppressed|setSuppressedIds/)
    assert.match(feedJs, /explicit/)
    assert.match(viewJsx, /autoplaySuppressed/)
    assert.match(viewJsx, /onTogglePlay\(asset, true\)/)
    assert.match(viewJsx, /if \(!canPlay \|\| userControlledRef\.current \|\| autoplaySuppressed\) return/)
    assert.match(viewJsx, /audition\.suppressedIds\.has\(asset\.id\)/)
  })

  it('stops card audition before opening the detail', () => {
    assert.match(viewJsx, /audition\.stop\(\)[\s\S]{0,80}onPreview|handleOpenPreview|openCloudPreview/)
  })
})

describe('Cloud card play surface tooltip (Issue #3058 PM copy fix)', () => {
  it('mirrors the approved aria template onto title so hover shows 名称 · 试听/停止', () => {
    // PM 核定：title 与 aria-label 同一逐字模板 `${name} · 试听|停止`，
    // 播放中模板切「停止」，未出播放键的行不带 title。
    assert.match(viewJsx, /aria-label=\{canPlay \? `\$\{displayName\} \$\{playing \? t\('cloud\.action\.pause'\) : t\('cloud\.action\.play'\)\}` : undefined\}/)
    assert.match(viewJsx, /title=\{canPlay \? `\$\{displayName\} \$\{playing \? t\('cloud\.action\.pause'\) : t\('cloud\.action\.play'\)\}` : undefined\}/)
  })
})
