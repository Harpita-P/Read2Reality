import { defineConfig } from 'vite';
import { iwsdkDev } from '@iwsdk/vite-plugin-dev';

// NOTE: The design spec referenced `iwsdk.config.json` + `virtual:iwsdk-project`
// from an older IWSDK API. In @iwsdk/core v1.1.0, the XR session options are
// passed directly to World.create() as a WorldOptions object — there is no
// config JSON file or virtual module. The iwsdkDev Vite plugin handles HTTPS
// and IWER emulation; the XR mode and features are configured in src/index.ts.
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
  },
});
