// Browser-safe slice of generation-engine for the XR runtime. The package index also exports the Kiro
// CLI agent runner (node:child_process); this entry point only re-exports pure functions and constants,
// so bundling it for Quest Browser pulls in no Node modules.
export { toSceneGraph } from './planning/compiler';
export type { SceneGraphResult, SceneGraphWarning } from './planning/compiler';
export { DEFAULT_STAGE_CONFIG } from './planning/stageConfig';
// Word Discovery (pure helpers only): the runtime needs the shape parser and the limits.
export { parseProceduralShape } from './planning/discovery';
export { DISCOVERY_CONFIG, PROCEDURAL_SHAPES } from '@wonderpages/shared';
export type {
  CompiledDiscovery,
  CompiledDiscoveryFact,
  DiscoveryEntity,
  DiscoveryEvent,
} from '@wonderpages/shared';
// Talk to the Story (pure helpers only).
export { validateAnswer, containsBannedTerm, containsUrl, asksPersonalInfo } from './conversation/answer';
export type { AnswerResult, AnswerRejectReason } from './conversation/answer';
export { CONVERSATION_CONFIG } from '@wonderpages/shared';
export type {
  CharacterPersona,
  CharacterPackageEntry,
  CharacterAudio,
  ConversationEvent,
} from '@wonderpages/shared';
