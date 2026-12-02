import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { outDir, sharedPlugins } from './vite.shared.ts'

/** Offscreen clipboard document (Chrome MV3 HTML entry). */
export default defineConfig({
  base: '/',
  plugins: [...sharedPlugins],
  build: {
    outDir,
    emptyOutDir: false,
    rollupOptions: {
      input: resolve(import.meta.dirname, 'offscreen/index.html'),
      output: {
        entryFileNames: 'offscreen/assets/[name].js',
        chunkFileNames: 'offscreen/assets/[name]-[hash].js',
        assetFileNames: 'offscreen/assets/[name][extname]',
      },
    },
  },
})

export { outDir }
