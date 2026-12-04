import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// This file lives inside web/, so the front end is self-contained: index.html,
// src/, public/ and the production build (web/dist) all belong to this folder.
const webRoot = fileURLToPath(new URL('.', import.meta.url));

// The API always runs privately on 127.0.0.1:3000.
// In development Vite proxies /api to it so cookies stay same-origin.
export default defineConfig({
  root: webRoot,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
    },
  },
  build: {
    // Relative to webRoot: the Express server serves this folder as DIST_DIR.
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
