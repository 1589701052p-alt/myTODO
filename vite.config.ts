import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3210',
    },
  },
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
    // Vite 8 bundles with rolldown, which honors output.codeSplitting.groups
    // (rollupOptions.output.manualChunks is only a deprecated compatibility
    // shim). Split React/runtime from the rest of the vendor code and the app
    // itself: every emitted chunk stays below the 500 kB warning threshold,
    // with no lazy-loading and no warning-threshold suppression involved.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 2,
            },
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
              priority: 1,
            },
          ],
        },
      },
    },
  },
})
