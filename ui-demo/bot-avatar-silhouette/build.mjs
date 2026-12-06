// Builds ui-demo/bot-avatar-silhouette-demo.html from the real avatar module, the real
// omnimux-bots stylesheet, and the vendored platform tokens, so the demo cannot drift from
// the shipped renderer. Run `node ui-demo/bot-avatar-silhouette/build.mjs` (add `--check` to
// fail when the committed demo is stale).
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const here = fileURLToPath(new URL('./', import.meta.url))
const root = join(here, '../..')
const require = createRequire(join(root, 'plugins/plugins/omnimux-bots/package.json'))
const esbuild = require('esbuild')
const out = join(here, '../bot-avatar-silhouette-demo.html')

const katexStub = {
  name: 'katex-css-stub',
  setup(build) {
    build.onResolve({ filter: /katex.*\.css$/ }, args => ({ path: args.path, namespace: 'katex-stub' }))
    build.onLoad({ filter: /.*/, namespace: 'katex-stub' }, () => ({ contents: '', loader: 'js' }))
  },
}

const result = await esbuild.build({
  entryPoints: [join(here, 'demo-entry.jsx')],
  outdir: join(here, '.out'),
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  minify: true,
  alias: { 'dsh-ui-kit': join(here, 'ui-kit-shim.jsx') },
  loader: { '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [katexStub],
  nodePaths: [join(root, 'node_modules'), join(root, 'plugins/plugins/omnimux-bots/node_modules')],
  logLevel: 'silent',
})

const js = result.outputFiles.find(file => file.path.endsWith('.js'))?.text ?? ''
const bundledCss = result.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n')
const tokens = await readFile(join(root, 'ui-demo/bots-projects/vendor/deepseek-harness/design-platform.css'), 'utf8')
const pluginCss = await readFile(join(root, 'plugins/plugins/omnimux-bots/src/client/styles.css'), 'utf8')
const demoCss = await readFile(join(here, 'demo.css'), 'utf8')

const html = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bot 极简剪影头像演示</title>
<style>
${tokens}
${bundledCss}
${pluginCss}
${demoCss}
</style>
</head>
<body>
<div id="root"></div>
<script>
${js.replace(/<\/script/gi, '<\\/script')}
</script>
</body>
</html>
`

if (process.argv.includes('--check')) {
  const current = await readFile(out, 'utf8').catch(() => '')
  if (current !== html) {
    console.error('ui-demo/bot-avatar-silhouette-demo.html is stale; run node ui-demo/bot-avatar-silhouette/build.mjs')
    process.exit(1)
  }
  console.log('bot-avatar-silhouette demo is up to date')
} else {
  await writeFile(out, html)
  console.log(`wrote ${out} (${html.length} bytes)`)
}
