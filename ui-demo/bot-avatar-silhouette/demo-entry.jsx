import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from 'dsh-ui-kit'
import { DEFAULT_BOT_COLORS } from '../../plugins/plugins/omnimux-bots/src/protocol.js'
import { avatarFromSeed, encodeAvatarShape, randomAvatarDna } from '../../plugins/plugins/omnimux-bots/src/avatar.js'
import { AvatarPicker, BotAvatar } from '../../plugins/plugins/omnimux-bots/src/client/avatar-art.jsx'
import { zh } from '../../plugins/plugins/omnimux-bots/src/client/locales.js'

const t = (key, vars = {}) => String(zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '')

const ROSTER = [
  ['主编', 'deepseek', 'bot-chief'],
  ['选题研究员', 'blue', 'bot-research'],
  ['文案编导', 'violet', 'bot-writer'],
  ['视觉编辑', 'orange', 'bot-visual'],
  ['数据分析', 'green', 'bot-data'],
  ['审校员', 'rose', 'bot-review'],
  ['发布专员', 'cobalt', 'bot-publish'],
  ['客服助理', 'black', 'bot-support'],
].map(([name, color, id]) => ({ id, name, color, role: name.slice(0, 2) }))

function Section({ title, children }) {
  return <section className="demo-section"><h2>{title}</h2>{children}</section>
}

function OldTile({ color }) {
  return <span className="omx-bot-avatar demo-old-tile" data-color={color} aria-hidden="true">
    <svg viewBox="0 0 16 16" width="13" height="13"><circle cx="8" cy="6" r="3" fill="currentColor" /><path d="M3 14c0-3 2.2-5 5-5s5 2 5 5z" fill="currentColor" /></svg>
  </span>
}

function BeforeAfter() {
  return <div className="demo-grid-2">
    <div className="demo-card">
      <h3>修改前：带底色方框与统一图标</h3>
      {ROSTER.map(bot => <div className="demo-row" key={bot.id}><OldTile color={bot.color} /><span>{bot.name}</span></div>)}
    </div>
    <div className="demo-card">
      <h3>修改后：无背景纯透明剪影图标（18px）</h3>
      {ROSTER.map(bot => <div className="demo-row" key={bot.id}><BotAvatar bot={bot} size={18} /><span>{bot.name}</span></div>)}
    </div>
  </div>
}

function SizeLadder() {
  const bot = { id: 'bot-ladder', color: 'violet' }
  const dna = { variant: 'cat', accessory: 'crown', outfit: 'scarf', eye: 'happy' }
  return <div className="demo-ladder">
    {[14, 16, 18, 24, 28, 40, 52].map(size => <figure key={size}>
      <BotAvatar bot={bot} dna={dna} size={size} /><figcaption>{size}px</figcaption>
    </figure>)}
    <p className="demo-note">20px 及以下自动简化：隐藏换装和细碎配饰，只保留改变轮廓的光环、天线、王冠和嫩芽；按内容动态收紧画布。</p>
  </div>
}

function Matrix() {
  const bot = { color: 'blue' }
  const base = { variant: 'classic', accessory: 'none', outfit: 'none', eye: 'pill' }
  const rows = [
    ['形态', ['classic', 'chubby', 'cat', 'cloud', 'mecha', 'flame', 'octo', 'horn'], 'variant'],
    ['配饰', ['none', 'headphones', 'halo', 'antenna', 'glasses', 'crown', 'sprout', 'visor'], 'accessory'],
    ['换装', ['none', 'scarf', 'bowtie', 'stripe', 'cape'], 'outfit'],
    ['眼神', ['pill', 'curious', 'happy', 'focus', 'wink', 'sparkle'], 'eye'],
  ]
  return <div className="demo-matrix">
    {rows.map(([label, ids, key]) => <div className="demo-matrix-row" key={key}>
      <strong>{label}</strong>
      {ids.map(id => <figure key={id}>
        <BotAvatar bot={bot} dna={{ ...base, [key]: id }} size={52} />
        <figcaption>{t(`avatarOpt_${key}_${id}`)}</figcaption>
      </figure>)}
    </div>)}
  </div>
}

function ColorRow() {
  return <div className="demo-colors">
    {DEFAULT_BOT_COLORS.map((color, i) => <BotAvatar key={color} bot={{ color }} dna={avatarFromSeed(`color-${i}`)} size={40} />)}
  </div>
}

function CreateDialog() {
  const [dna, setDna] = useState(() => randomAvatarDna())
  const [color, setColor] = useState('violet')
  const [tab, setTab] = useState('variant')
  const [name, setName] = useState('文案编导')
  return <div className="demo-dialog" role="group" aria-label="新建 Bot">
    <h3>新建 Bot</h3>
    <label className="demo-field"><span>{t('name')}</span>
      <input value={name} onChange={event => setName(event.target.value)} />
    </label>
    <div className="demo-field"><span>{t('avatar')}</span>
      <AvatarPicker value={dna} color={color} onChange={setDna} t={t} tab={tab} onTabChange={setTab} />
    </div>
    <div className="demo-field"><span>{t('color')}</span>
      <div className="omx-bot-swatches">
        {DEFAULT_BOT_COLORS.map(swatch => <Button key={swatch} size="xs" variant="ghost" className="omx-bot-swatch"
          data-color={swatch} aria-label={t('colorLabel', { color: swatch })} aria-pressed={swatch === color} onClick={() => setColor(swatch)} />)}
      </div>
    </div>
    <p className="demo-code" data-testid="avatar-code">{encodeAvatarShape(dna)}</p>
  </div>
}

function EditPanel() {
  const [dna, setDna] = useState(avatarFromSeed('bot-writer'))
  const bot = { id: 'bot-writer', name: '文案编导', color: 'violet' }
  return <div className="demo-card">
    <div className="demo-inspector-head"><BotAvatar bot={bot} dna={dna} size={24} label={t('avatar')} /><h3>文案编导</h3></div>
    <div className="omx-avatar-picker-head">
      <BotAvatar bot={bot} dna={dna} size={40} className="omx-avatar-preview" />
      <Button size="sm" variant="outline" onClick={() => setDna(randomAvatarDna())}>{t('avatarRandom')}</Button>
    </div>
    <p className="demo-note">检查面板设置页的随机按钮立即保存，完整编辑走编辑弹窗。</p>
  </div>
}

function GroupStrip() {
  return <div className="demo-card">
    <div className="demo-chips">
      {ROSTER.slice(0, 4).map(bot => <span className="demo-chip" key={bot.id}><BotAvatar bot={bot} size={16} />{bot.name}</span>)}
    </div>
    <div className="demo-msg"><BotAvatar bot={ROSTER[1]} size={16} /><strong>选题研究员</strong><span>三个角度已整理，@文案编导 请选一个。</span></div>
    <div className="demo-mention">
      {ROSTER.slice(0, 3).map(bot => <div className="demo-mention-row" key={bot.id}><BotAvatar bot={bot} size={16} /><span>@{bot.name}</span><em>{bot.role}</em></div>)}
    </div>
  </div>
}

function App() {
  const params = new URLSearchParams(location.search)
  const [dark, setDark] = useState(params.has('dark'))
  const [narrow, setNarrow] = useState(params.has('narrow'))
  document.body.toggleAttribute('data-ds-dark-theme', dark)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  return <div className="demo-shell" data-narrow={narrow || undefined}>
    <header className="demo-top">
      <h1>Bot 极简剪影头像</h1>
      <div className="demo-toggles">
        <Button size="sm" variant="outline" aria-pressed={dark} onClick={() => setDark(!dark)}>{dark ? '亮色' : '暗色'}</Button>
        <Button size="sm" variant="outline" aria-pressed={narrow} onClick={() => setNarrow(!narrow)}>{narrow ? '宽屏' : '窄屏'}</Button>
      </div>
    </header>
    <Section title="修改前后"><BeforeAfter /></Section>
    <Section title="新建 Bot：默认随机，可逐项挑选"><CreateDialog /></Section>
    <Section title="编辑 Bot 与检查面板"><EditPanel /></Section>
    <Section title="群聊成员与提及"><GroupStrip /></Section>
    <Section title="全部形态、配饰、换装与眼神"><Matrix /></Section>
    <Section title="19 种主题色"><ColorRow /></Section>
    <Section title="尺寸梯度与细节分级"><SizeLadder /></Section>
  </div>
}

createRoot(document.getElementById('root')).render(<App />)
