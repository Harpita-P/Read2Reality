/**
 * WonderPages XR entry. Routes by URL and loads only what the route needs:
 * - Lobby (`/`, `/?lobby=1`): DOM only, no Three.js or IWSDK.
 * - Everything else (`?book=&page=`, `?experience=1`, `?testscene=1`): the XR app in `app.ts`.
 */
import { chooseRoute } from './lobby/route';
if (chooseRoute(window.location.search) === 'lobby') {
  const { startLobby } = await import('./lobby/lobby');
  startLobby();
} else {
  await import('./app');
}
