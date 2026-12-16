import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const bridge = `http://127.0.0.1:${process.env.BOARD_PORT ?? 8787}`

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // Same-origin proxy: the browser only ever talks to its own loopback origin.
    proxy: { '/api': { target: bridge, changeOrigin: false } },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
})
