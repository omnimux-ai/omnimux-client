import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OPTIONAL_BUNDLES } from '../src/upstream-family.ts'
import { PACKAGED_RUNTIME_DIR } from '../scripts/mac-runtime.ts'
import { expect, it } from 'vitest'
import { WITHHELD_OFFICIAL_BUNDLES } from '../src/upstream-family-labels.ts'

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
it('declares the in-scope official optional bundles as discoverable, version-aligned installation dependencies', () => {
  const next = read('../package.json')
  const require = createRequire(new URL('../package.json', import.meta.url))
  for (const name of OPTIONAL_BUNDLES) {
    if (WITHHELD_OFFICIAL_BUNDLES.some(withheld => withheld === name)) continue
    expect(next.dependencies[name], name).toBe(next.dependencies['@deepseek-ai/dsh-app-boot'])
    const installed = JSON.parse(readFileSync(require.resolve(`${name}/package.json`), 'utf8'))
    expect(installed.version, name).toBe(next.dependencies[name])
    expect(installed.dsh?.bundle?.patch, name).toBeTruthy()
  }
})

it('keeps new upstream optional bundles out of this Desktop release and its official offers', () => {
  const next = read('../package.json')
  for (const name of WITHHELD_OFFICIAL_BUNDLES) {
    expect(next.dependencies, name).not.toHaveProperty(name)
    expect(next.dsh.optionalBundles, name).not.toContain(name)
    expect(OPTIONAL_BUNDLES, name).toContain(name)
  }
})

it('archives the application like upstream Desktop with expected fuses and native inventory', () => {
  const next = read('../package.json')
  expect(next.version).toMatch(/^\d+\.\d+\.\d+/u)
  expect(next.desktopName).toBe(`${next.build.linux.executableName}.desktop`)
  expect(next.repository).toEqual({
    type: 'git',
    url: 'git+https://github.com/anywhere-labs/deepseek-harness-desktop.git',
    directory: 'dsh-desktop-next',
  })
  expect(next.build.appId).toBe('ai.omnimux.desktop')
  expect(next.build.asar).toBe(true)
  for (const platform of ['mac', 'win', 'linux']) expect(next.build[platform].asar, platform).toBeUndefined()
  // Both CPU builds archive identical bytes, so the universal build keeps one archive. Merging would
  // rebuild it with one unpack glob per unpacked file and overflow minimatch, as 9ecf5ce32b found.
  expect(next.build.mac.mergeASARs).toBe(false)
  // Electron's own fs and dlopen read the archive; child processes, shells and nativeImage need these physically.
  expect(next.build.asarUnpack).toEqual(expect.arrayContaining(['**/*.{node,dylib,dll,so,exe}', '**/*.so.*', '**/spawn-helper',
    '**/@deepseek-ai/node-addon-system-*/bin/landlock-run', '**/@vscode/ripgrep-*/bin/rg', '**/@dataiku/uv-*/bin/uv', '**/meshcall-router-*/bin/*',
    '**/node_modules/@deepseek-ai/libreoffice-kit-*/**/*', '**/node_modules/pnpm/**/*',
    '**/node_modules/@agents-anywhere/dsh-bridge-next/lib/bundled-connector/**/*', '**/node_modules/@deepseek-ai/dsh-agent-preset/**/*',
    '**/node_modules/@deepseek-ai/dsh-skill-badge/**/*', '**/node_modules/@deepseek-ai/dsh-skill-office/**/*',
    '**/node_modules/@deepseek-ai/dsh-cua-macos/**/*', '**/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/**/*']))
  // The prepared tree is archived verbatim, as upstream archives its prepared dsh tree: one file set for the
  // shell files and one for the dependency tree, because electron-builder leaves out a file set's root node_modules.
  expect(next.build.files).toEqual([{ from: '${env.DSH_NEXT_PAYLOAD_DIR}', filter: ['**/*'] },
    { from: '${env.DSH_NEXT_PAYLOAD_DIR}/node_modules', to: 'node_modules', filter: ['**/*'] }])
  for (const platform of ['mac', 'win', 'linux']) expect(next.build[platform].files, platform).toBeUndefined()
  // electron-builder collects node_modules itself unless beforeBuild declines, and npmRebuild: false would skip that hook.
  expect(next.build.beforeBuild).toBe('./scripts/before-build.ts')
  expect(next.build.npmRebuild).toBeUndefined()
  // beforePack only adds the Office closure of the prepared payload to the unpack patterns.
  expect(next.build.beforePack).toBe('./scripts/prepare-pack.ts')
  // Unpack patterns are matched below the application directory, so payload-root patterns name the prepared directory.
  expect(next.build.asarUnpack).toEqual(expect.arrayContaining(['${env.DSH_NEXT_PAYLOAD_DIR}/scripts/node-bin/**/*', '${env.DSH_NEXT_PAYLOAD_DIR}/assets/**/*', '${env.DSH_NEXT_PAYLOAD_DIR}/build/**/*']))
  expect(next.build.asarUnpack.every((pattern: string) => pattern.startsWith('**/') || pattern.startsWith('${env.DSH_NEXT_PAYLOAD_DIR}/'))).toBe(true)
  expect(next.build.afterPack).toBe('./scripts/verify-packaged.ts')
  expect(next.build.afterAllArtifactBuild).toBe('./scripts/verify-fuses.ts')
  expect(next.build.electronFuses).toEqual({
    enableCookieEncryption: true,
    enableEmbeddedAsarIntegrityValidation: false,
    enableNodeCliInspectArguments: false,
    enableNodeOptionsEnvironmentVariable: false,
    onlyLoadAppFromAsar: false,
    resetAdHocDarwinSignature: true,
    runAsNode: true,
  })
  expect(next.build.mac.artifactName).toBe('OmniMux-${version}-${arch}.${ext}')
  expect(next.build.mac.x64ArchFiles).toBeUndefined()
  expect(next.build.mac.extraResources).toEqual([{ from: '${env.DSH_NEXT_RUNTIME_DIR}', to: 'runtime' }, { from: '${env.DSH_NEXT_PAYLOAD_DIR}/package.json', to: 'app/package.json' }])
  expect(next.build.win.extraResources).toEqual([{ from: '.desktop-build/runtime', to: 'runtime' }])
  expect(next.build.linux.extraResources).toEqual([{ from: '.desktop-build/runtime', to: 'runtime' }])
  expect(next.build.extraResources).toBeUndefined()
  expect(next.build.mac.signIgnore).toContain('/Contents/Resources/runtime/(?:arm64|x64)/primary-runtime(?:/|$)')
  expect(next.scripts['prepare:runtime']).toBe('node scripts/prepare-runtime.ts')
  // Like upstream Desktop's dev launcher, every development launch prepares the payload before the shell starts.
  expect(next.scripts.dev).toBe('yarn build && yarn prepare:runtime && node scripts/start.mjs')
  expect(next.scripts.start).toBe('yarn prepare:runtime && node scripts/start.mjs')
  expect(next.dependencies['@deepseek-ai/dsh-tool-workspace-dependencies']).toBe(next.dependencies['@deepseek-ai/dsh'])
  // The Host no longer mounts Office skills; only the runtime preparation reads the skill's assets at build time.
  expect(next.dependencies['@deepseek-ai/dsh-skill-office']).toBeUndefined()
  expect(next.devDependencies['@deepseek-ai/dsh-skill-office']).toBe(next.dependencies['@deepseek-ai/dsh'])
  expect(next.build.mac.icon).toBe('build/app-icon.icon')
  expect(existsSync(new URL('../build/app-icon.icon/icon.json', import.meta.url))).toBe(true)
  expect(next.build.nsis).toMatchObject({ oneClick: false, perMachine: false, allowElevation: true, allowToChangeInstallationDirectory: true })
  expect(next.build.mac.notarize).toBe(true)
  expect(next.build.dmg.format).toBe('ULFO')
})

it('gives the Linux packages a hicolor icon for every theme size up to 512 pixels', async () => {
  const next = read('../package.json')
  expect(next.build.linux.icon).toBe('build/icons')
  // Resolve the icon as electron-builder's Linux targets do; the Debian package and the AppImage install each result
  // under hicolor/<size>x<size>/apps. A single PNG resolves to its own 1024x1024, which the hicolor theme does not declare.
  const require = createRequire(new URL('../package.json', import.meta.url))
  const { convertIcon } = require('app-builder-lib/out/util/iconConverter.js')
  const project = fileURLToPath(new URL('..', import.meta.url))
  const outDir = mkdtempSync(join(tmpdir(), 'dsh-linux-icons-'))
  try {
    const { icons, isFallback } = await convertIcon({ sources: [next.build.linux.icon], fallbackSources: [], roots: [join(project, 'build'), project], format: 'set', outDir })
    expect(isFallback).toBe(false)
    expect(icons.map((icon: { size: number }) => icon.size)).toEqual([16, 22, 24, 32, 48, 64, 128, 256, 512])
    for (const { file, size } of icons) {
      const png = readFileSync(file)
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], file).toEqual([size, size])
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
})

it('makes the Debian package depend on the GBM and ALSA libraries the executable links', () => {
  const next = read('../package.json')
  // A depends list replaces electron-builder's default Depends, so it keeps every default and appends what the executable
  // also links: none of the defaults pulls in libgbm.so.1 or libasound.so.2, and on minimal Debian and Ubuntu systems the
  // installed application then cannot start. Since the 64-bit time_t transition libasound2 is a virtual package, and
  // OSS4's ALSA emulation provides it without a version; the version bound leaves only the real ALSA library to apt.
  const require = createRequire(new URL('../package.json', import.meta.url))
  const { default: FpmTarget } = require('app-builder-lib/out/targets/FpmTarget.js')
  expect(next.build.deb.depends).toEqual([...FpmTarget.prototype.getDefaultDepends.call(undefined, 'deb'), 'libgbm1', 'libasound2 (>= 1.0.17)'])
})
