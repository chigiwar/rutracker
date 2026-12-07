import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

const alias = { '@shared': resolve('src/shared'), '@core': resolve('src/core') }

// Main-process code and the sandboxed preload are emitted as CommonJS
// (sandboxed preloads cannot be ES modules). To add a utility process or a worker
// thread later, add another entry to `build.rollupOptions.input` of `main`.
// Chunks stay next to the entries because importer.ts finds prepare-worker.js relative to itself.
const cjs = { output: { format: 'cjs' as const, entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' } }

export default defineConfig({
  main: {
    resolve: { alias },
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts'), 'prepare-worker': resolve('src/core/prepare-worker.ts') }, ...cjs } }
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
