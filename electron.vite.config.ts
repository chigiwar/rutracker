import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

const alias = { '@shared': resolve('src/shared'), '@core': resolve('src/core') }

// Main-process code and the sandboxed preload are emitted as CommonJS
// (sandboxed preloads cannot be ES modules). Each utility process and worker thread is an entry of
// its own. Chunks stay next to the entries because files there find each other by relative path.
const cjs = { output: { format: 'cjs' as const, entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' } }

const mainEntries = {
  index: resolve('src/main/index.ts'),
  'query-process': resolve('src/main/query-process.ts'),
  'importer-process': resolve('src/main/importer-process.ts'),
  'torrent-process': resolve('src/main/torrent-process.ts'),
  'semantic-process': resolve('src/main/semantic-process.ts'),
  'prepare-worker': resolve('src/core/prepare-worker.ts'),
  'warm-worker': resolve('src/core/warm-worker.ts')
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: { rollupOptions: { input: mainEntries, ...cjs } }
  },
  preload: {
    resolve: { alias },
    build: { rollupOptions: { input: { index: resolve('src/preload/index.ts') }, ...cjs } }
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias },
    plugins: [react()],
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html') } } }
  }
})
