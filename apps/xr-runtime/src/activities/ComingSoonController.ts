// Placeholder for categories whose controller is not registered yet (Word Building and Color &
// Paint arrive in Task 4). It lets the runner work end to end: the child sees a friendly note and
// can press Skip.
import type { ActivityController } from './types';

export function createComingSoonController(): ActivityController {
  return {
    async start(ctx) {
      ctx.panel.setFeedback('Coming soon! Press Skip to keep going.', 'neutral');
    },
    dispose() {},
  };
}
