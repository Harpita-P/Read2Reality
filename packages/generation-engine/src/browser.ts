// Browser-safe slice of generation-engine for the XR runtime. The package index also exports the Kiro
// CLI agent runner (node:child_process); this entry point only re-exports pure functions and constants,
// so bundling it for Quest Browser pulls in no Node modules.
export { toSceneGraph } from './planning/compiler';
export type { SceneGraphResult, SceneGraphWarning } from './planning/compiler';
export { DEFAULT_STAGE_CONFIG } from './planning/stageConfig';
