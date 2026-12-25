import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // In development the browser calls the API on the same origin, so no CORS.
    proxy: {
      '/answer': 'http://localhost:3000',
      '/reviews': 'http://localhost:3000',
    },
  },
});
