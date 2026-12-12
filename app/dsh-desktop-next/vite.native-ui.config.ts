import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('./src/native-ui', import.meta.url)),
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    // The official browser entry is a DSH Loader registration, so this standalone document compiles the primitives' sources.
    alias: { '@deepseek-ai/dsh-client-ui-primitives/client': fileURLToPath(new URL('./src/native-ui/primitives.ts', import.meta.url)) },
    dedupe: ['react', 'react-dom'],
  },
  // Native documents allow only same-origin assets, including fonts from official UI atoms.
  build: { outDir: fileURLToPath(new URL('./lib/native-ui', import.meta.url)), emptyOutDir: true, assetsInlineLimit: 0 },
})
