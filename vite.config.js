import { defineConfig } from 'vite';
import { kingsLandsDataPlugin } from './scripts/data/viteDataPlugin.mjs';

export default defineConfig({
  plugins: [kingsLandsDataPlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true
  },
  worker: {
    format: 'es'
  }
});
