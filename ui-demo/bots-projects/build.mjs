import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { Script } from 'node:vm'

const here = new URL('./', import.meta.url)
const text = path => readFile(new URL(path, here), 'utf8')
const dsBot = 'https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/'
const harness = 'https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/'
const pins = [
  ['threads.js', 17732, 'eed00a8b47a9d6a44a57354b4710b0a6621bc9088a379edc8e77859575c4c741', dsBot + 'ds-bot/src/host/threads.js'],
  ['mentions.js', 4059, 'a011d792da173dcf86f3a480ea8b9f8411528bf0b9a99db36a37e6b0e0aeecec', dsBot + 'ds-bot/src/shared/mentions.js'],
  ['room-message.js', 7575, '9a51a6c1fd95ab1cb3b5e91b6fc15177d771d5469309ec9c5ea437e45b2d5cb4', dsBot + 'ds-bot/src/host/room-message.js'],
  ['LICENSE', 11357, 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4', dsBot + 'LICENSE'],
  ['NOTICE', 18626, 'd7e82004e8de9384513ba65e294126afdc5fdf46bf016f2b50f077f5258da2aa', dsBot + 'NOTICE'],
  ['deepseek-harness/design-platform.css', 29861, '3234f318769ea5065013793d58d98b235948486789d69ea16e850bd3713babcc', harness + 'packages/client/ui-theme/src/styles/design-platform.css'],
  ['deepseek-harness/LICENSE', 1065, 'ebb4f09972aee8608be255debaf78451a68e95c290f55c240dec2ecfa16ea6be', harness + 'LICENSE'],
]

async function readVendor() {
  const content = new Map()
  for (const [name, size, sha256] of pins) {
    const bytes = await readFile(new URL(`vendor/${name}`, here))
    if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new Error(`Upstream byte count or SHA-256 mismatch: vendor/${name}`)
    }
    content.set(name, bytes.toString('utf8'))
  }
  return content
}

// These four acyclic modules use named imports and exported functions/constants.
// Keep their private declarations in separate scopes. Reject unsupported syntax at build time.
function bundle(entries) {
  const modules = new Map()
  const parts = ['(() => {', '"use strict"']
  for (const [path, source] of entries) {
    const imports = []
    const exports = []
    const body = source.replace(/^import\s+\{([\w\s,]+)\}\s+from\s+(['"])([^'"]+)\2[ \t]*;?[ \t]*$/gm,
      (_, bindings, quote, dependency) => {
        const target = modules.get(dependency)
        const names = bindings.split(',').map(name => name.trim()).filter(Boolean)
        for (const name of names) {
          if (!target?.exports.includes(name)) throw new Error(`${path}: unknown import ${name} from ${dependency}`)
        }
        imports.push(`const { ${names.join(', ')} } = ${target.id}`)
        return ''
      }).replace(/^export ((?:async )?function|const) (\w+)/gm, (_, kind, name) => {
        exports.push(name)
        return `${kind} ${name}`
      })
    const id = `__demoModule${modules.size}`
    modules.set(path, { id, exports })
    parts.push(`// ${path}\nconst ${id} = (() => {`, ...imports, body, `return { ${exports.join(', ')} }`, '})()')
  }
  parts.push('})()')
  const js = parts.join('\n')
  new Script(js, { filename: 'bots-projects-demo.js' })
  return js
}

async function build(vendor) {
  const js = bundle([
    ['./vendor/threads.js', vendor.get('threads.js')],
    ['./vendor/mentions.js', vendor.get('mentions.js')],
    ['./vendor/room-message.js', vendor.get('room-message.js')],
    ['./model.js', await text('model.js')],
    ['./view.js', await text('view.js')],
    ['./app.js', await text('app.js')],
  ])
  const css = `${vendor.get('deepseek-harness/design-platform.css')}\n${await text('style.css')}`
  const origins = pins.map(([name, size, hash, url]) => `${name} (${size} bytes, SHA-256 ${hash})\n${url}`).join('\n\n')
  const notices = [
    'OmniMux demo: ui-demo/bots-projects/\nRepository: https://github.com/omnimux-ai/omnimux-client',
    `OmniMux LICENSE\n${await text('../../LICENSE')}`, origins,
    `DS Bot v0.4.3 LICENSE\n${vendor.get('LICENSE')}`, `DS Bot v0.4.3 NOTICE\n${vendor.get('NOTICE')}`,
    `DeepSeek Harness LICENSE\n${vendor.get('deepseek-harness/LICENSE')}`,
    'DS Bot build adaptation: export declarations become named members of an inline module scope.',
  ].join('\n\n')
  if (/<\/script\b/i.test(js) || /<\/style\b/i.test(css) || /<\/script\b/i.test(notices)) {
    throw new Error('An inline source contains an HTML closing tag for its enclosing element')
  }
  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OmniMux 工作台</title>
<style>${css}</style>
</head>
<body>
<div id="app"></div>
<script type="text/plain" id="source-and-licenses">${notices}</script>
<script>${js}</script>
</body>
</html>
`
}

const vendor = await readVendor()
if (process.argv[2] === '--verify-vendor') {
  console.log(`Verified ${vendor.size} pinned upstream files.`)
} else if (process.argv.length === 2) {
  const html = await build(vendor)
  await writeFile(new URL('../bots-projects-demo.html', here), html)
  console.log('Built ui-demo/bots-projects-demo.html')
} else {
  throw new Error('Usage: node ui-demo/bots-projects/build.mjs [--verify-vendor]')
}
