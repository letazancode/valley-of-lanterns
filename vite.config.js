import { defineConfig } from 'vite';

// The scene is hosted from a subfolder, so every built path stays relative.
export default defineConfig({
  base: './',
  server: { host: '127.0.0.1', port: 5214, strictPort: true },
  preview: { host: '127.0.0.1', port: 5214, strictPort: true },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
