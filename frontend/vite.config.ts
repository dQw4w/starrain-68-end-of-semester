import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// VITE_API_PROXY_TARGET points the dev server at a backend on another port.
const apiTarget = process.env.VITE_API_PROXY_TARGET || 'http://localhost:8000'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // reachable from phones on the LAN during dev
    proxy: {
      '/api': apiTarget,
      '/media': apiTarget,
      '/ws': { target: apiTarget.replace('http', 'ws'), ws: true },
    },
  },
  build: {
    outDir: '../backend/static',
    emptyOutDir: true,
  },
})
