import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// React screens live in web/. In development, /api calls go to the Express
// server on port 3000. In production, Express serves the built files itself.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000' },
  },
});
