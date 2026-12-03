import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

// The browser uses relative /api URLs on one origin (docs/auth-api.md). In development this server
// proxies /api to the backend, which by default listens on 127.0.0.1:8000. Add this dev origin
// (http://127.0.0.1:5173) to DONUT_ALLOWED_ORIGINS on the backend so login and writes are accepted.
const backend = process.env.DONUT_API_URL ?? 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // Keep the browser's Origin header: the backend checks it against its allowed origins.
    proxy: { '/api': { target: backend, changeOrigin: false } },
  },
  // Run the compiled app against the same backend during isolated browser tests.
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    proxy: { '/api': { target: backend, changeOrigin: false } },
  },
})
