import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import { iwsdkDev } from '@iwsdk/vite-plugin-dev';
import type { ConversationHandler, ExperienceHandler, SpeechTokenHandler } from '@wonderpages/backend/serving';

// Repository root (this file lives in apps/xr-runtime); generated packages are in <root>/experiences.
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Serves generated Experience_Packages at /api/experiences on the dev server's own HTTPS origin.
 * The handler is TypeScript source in a workspace package, so it is loaded through the dev server's own
 * transform pipeline (ssrLoadModule) instead of Node's native loader (which cannot run its
 * extensionless imports or parameter properties). The module is loaded on the first /api/experiences
 * request, after the server is fully initialised; loading it inside configureServer itself makes Vite
 * externalise the nested workspace imports. `apply: 'serve'` keeps backend code out of `vite build`.
 */
const API_BASE = '/api/experiences';

function experienceServing(): Plugin {
  return {
    name: 'wonderpages-experience-serving',
    apply: 'serve',
    configureServer(server) {
      let handler: Promise<ExperienceHandler> | undefined;
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split(/[?#]/, 1)[0] ?? '';
        if (path !== API_BASE && !path.startsWith(`${API_BASE}/`)) return next();
        handler ??= server
          .ssrLoadModule('@wonderpages/backend/serving')
          .then((m) => (m as typeof import('@wonderpages/backend/serving')).createExperienceHandler({ root: repoRoot, basePath: API_BASE }));
        handler.then((h) => h(req, res, next)).catch((err: unknown) => {
          handler = undefined;
          next(err);
        });
      });
    },
  };
}

/** Mints single-use ElevenLabs Scribe tokens at POST /api/speech/token (dev server only; key stays server-side). */
const SPEECH_TOKEN_PATH = '/api/speech/token';

function speechTokenServing(): Plugin {
  return {
    name: 'wonderpages-speech-token',
    apply: 'serve',
    configureServer(server) {
      let handler: Promise<SpeechTokenHandler> | undefined;
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split(/[?#]/, 1)[0] ?? '';
        if (path !== SPEECH_TOKEN_PATH) return next();
        handler ??= server
          .ssrLoadModule('@wonderpages/backend/serving')
          .then((m) => (m as typeof import('@wonderpages/backend/serving')).createSpeechTokenHandler({ root: repoRoot }));
        handler.then((h) => h(req, res, next)).catch((err: unknown) => {
          handler = undefined;
          next(err);
        });
      });
    },
  };
}

/** Talk to the Story: POST /api/conversation/turn and GET /api/conversation/audio/... (dev server only). */
const CONVERSATION_BASE = '/api/conversation';

function conversationServing(): Plugin {
  return {
    name: 'wonderpages-conversation',
    apply: 'serve',
    configureServer(server) {
      let handler: Promise<ConversationHandler> | undefined;
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split(/[?#]/, 1)[0] ?? '';
        if (path !== CONVERSATION_BASE && !path.startsWith(`${CONVERSATION_BASE}/`)) return next();
        handler ??= server
          .ssrLoadModule('@wonderpages/backend/serving')
          .then((m) => (m as typeof import('@wonderpages/backend/serving')).createConversationHandler({ root: repoRoot }));
        handler.then((h) => h(req, res, next)).catch((err: unknown) => {
          handler = undefined;
          next(err);
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [
    experienceServing(),
    speechTokenServing(),
    conversationServing(),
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
  // Workspace packages are TypeScript source; keep them inside Vite's transform for ssrLoadModule.
  ssr: { noExternal: [/^@wonderpages\//] },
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
