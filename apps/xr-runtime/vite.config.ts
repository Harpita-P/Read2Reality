import { defineConfig } from 'vite';
import { iwsdkDev } from '@iwsdk/vite-plugin-dev';


export default defineConfig({
  plugins: [
    iwsdkDev({
      emulator: {
        device: 'metaQuest3',
        // Skip IWER injection on the actual Quest Browser (it has native WebXR)
        userAgentException: /OculusBrowser/,
        activation: 'localhost',
      },
      // Self-signed HTTPS cert — required for WebXR on physical headsets
      https: true,
    }),
  ],
  build: {
    // src/index.ts uses top-level await. Quest Browser is a current Chromium,
    // so there is no need to down-level to Vite's default (chrome87) target.
    target: 'esnext',
  },
  server: {
    host: '0.0.0.0', // Expose on LAN so Quest Browser can reach it
    port: 5173,
    // Experiences, speech token and conversation are served by the Api_Server (`npm run api`), same /api URLs.
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
        timeout: 0,
        proxyTimeout: 0,
      },
    },
  },
});
