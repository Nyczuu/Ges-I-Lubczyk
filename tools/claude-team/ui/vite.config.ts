import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// Built by `vite build ui` (root = ui/), served by src/http/server.ts from ui/dist.
export default defineConfig({
  plugins: [preact()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:4870',
      '/ws': { target: 'ws://127.0.0.1:4870', ws: true },
    },
  },
});
