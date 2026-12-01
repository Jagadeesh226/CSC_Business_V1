import { defineConfig, mergeConfig } from 'vite'
import base from '../vite.config.ts'

// The normal config, with /api forwarded to the browser test's own backend
// (port 8010) instead of the development one (8000).
export default mergeConfig(
  base,
  defineConfig({
    server: {
      proxy: { '/api': { target: 'http://127.0.0.1:8010', changeOrigin: false } },
    },
  }),
)
