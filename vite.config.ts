import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    rollupOptions: {
      input: { index: fileURLToPath(new URL('./index.html', import.meta.url)), aiRender: fileURLToPath(new URL('./ai-render.html', import.meta.url)) },
    },
  },
});
