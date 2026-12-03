// Word Discovery contracts (Spec 7B). Types and plain constants only; no runtime dependencies.
//
// Discoveries are supplemental, optional content: a few short facts about a story noun, each shown
// beside its own 3D visual. They never alter story entities, scene configurations or activities.
//
// The facts are model-generated and NOT externally verified. The deterministic validators screen
// form and phrasing only (count, length, repetition of the story, hedging, banned terms); they cannot
// check truth. Parents should review them.
import type { AssetRequestIntent } from './scene-plan';

export const DISCOVERY_ANALYSIS_SCHEMA_VERSION = 'storybook-analysis.discoveries.v1' as const;
export const DISCOVERY_PLAN_SCHEMA_VERSION = 'scene-plan.discoveries.v1' as const;

/** Prefix of every compiler-assigned discovery entity / asset id, so ids never collide with story ids. */
export const DISCOVERY_ID_PREFIX = 'd-' as const;

/**
 * Building blocks understood by the runtime's procedural factory (composable with `+`, for example
 * `crescent+star`). Generic shapes, not a catalogue of concepts. Keep in step with
 * `PROCEDURAL_SHAPE_TOKENS` in `apps/xr-runtime/src/stage/proceduralFactory.ts`.
 */
export const PROCEDURAL_SHAPES = [
  'sphere', 'box', 'cone', 'cylinder', 'crescent', 'star', 'egg', 'stem', 'leaf', 'twig', 'arch', 'rock',
] as const;
export type ProceduralShape = (typeof PROCEDURAL_SHAPES)[number];

/**
 * The single source for every Discovery limit and phrasing rule. Prompt builders and both
 * validators read it; nothing else hard-codes these values.
 */
export const DISCOVERY_CONFIG = {
  /** Discovery_Limit: most discoveries on one page (one character/noun per page; older packages may hold up to 3). */
  maxPerPage: 1,
  factsPerDiscovery: 3,
  maxFactWords: 12,
  maxFactChars: 120,
  maxWordChars: 64,
  maxConceptNameChars: 60,
  maxConceptDescriptionChars: 200,
  /** A fact is rejected when the Jaccard overlap of content tokens with any one sentence exceeds this. */
  maxOverlapRatio: 0.6,
  /** ...or when this share of the fact's own content tokens already occurs in one sentence. */
  maxContainmentRatio: 0.85,
  /** Containment is only judged for facts with at least this many content tokens. */
  minTokensForContainment: 3,
  /** Display height of one fact visual or the centre model, in metres (miniature exhibits). */
  visualHeightMeters: { min: 0.03, max: 0.3 },
  /** Display height of the centre (original) model. */
  centerHeightMeters: { min: 0.05, max: 0.4 },
  /** Most `+`-joined parts in one procedural shape string. */
  maxProceduralParts: 5,
  /** A fact containing one of these is treated as hedged. */
  hedgeWords: [
    'some', 'many', 'most', 'usually', 'often', 'sometimes', 'typically', 'mostly', 'generally', 'may', 'might',
  ],
  /**
   * Absolute words. A fact starting with "all"/"every", or containing "every", "always" or "never",
   * is an unhedged generalisation unless it contains a hedge word or its `qualifier` flag is set.
   * A simple word heuristic; it cannot judge whether the claim is narrowly true.
   */
  absoluteWords: ['all', 'every', 'always', 'never'],
  /** Whole-word, case-insensitive. Form and phrasing screen only; not a safety guarantee. */
  bannedTerms: [
    'kill', 'kills', 'killed', 'killing', 'blood', 'bloody', 'die', 'dies', 'died', 'dead', 'death', 'deadly',
    'weapon', 'gun', 'bomb', 'drug', 'drugs', 'alcohol', 'beer', 'wine', 'sex', 'sexual', 'naked', 'hate',
    'stupid', 'ugly', 'suicide', 'murder', 'war',
  ],
  /** Ignored when comparing a fact with the story sentences. */
  stopWords: [
    'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'up', 'out',
    'is', 'are', 'was', 'were', 'be', 'been', 'it', 'its', 'they', 'them', 'their', 'he', 'she', 'his', 'her',
    'this', 'that', 'these', 'those', 'as', 'so', 'do', 'does', 'did', 'has', 'have', 'had', 'can', 'will',
  ],
} as const;

/** Issue codes raised by the discovery validators (members of `ValidationIssueCode`). */
export type DiscoveryIssueCode =
  | 'DISCOVERY_ENTITY_INVALID' // missing, unknown or unsuitable (named character) entityRef
  | 'DISCOVERY_FACT_COUNT'
  | 'DISCOVERY_FACT_DUPLICATE'
  | 'DISCOVERY_FACT_LENGTH'
  | 'DISCOVERY_FACT_OVERLAP'
  | 'DISCOVERY_FACT_GENERALISATION'
  | 'DISCOVERY_BANNED_TERM'
  | 'DISCOVERY_VISUAL_INVALID' // empty visual concept, bad shape token, bad size, unresolvable story visual
  | 'DISCOVERY_LIMIT';

// --- Analysis side (storybook-analyst) -----------------------------------------------------------

export interface DiscoveryVisualConcept {
  name: string;
  /** Short visual description suitable for one 3D model. */
  description: string;
}

export interface DiscoveryFact {
  /** At most `DISCOVERY_CONFIG.maxFactWords` words; adds knowledge beyond the story sentence. */
  text: string;
  visualConcept: DiscoveryVisualConcept;
  /** True when the fact is already hedged ("some", "many", "most", ...). Not verified. */
  qualifier: boolean;
  /** Always supplemental: never story content. */
  source: 'supplemental';
}

export interface AnalysisDiscovery {
  word: string;
  /** Slug of a story entity. */
  entityRef: string;
  /** Exactly `DISCOVERY_CONFIG.factsPerDiscovery` distinct facts. */
  facts: DiscoveryFact[];
}

/** Output of the analyst in discovery mode: only discoveries. */
export interface DiscoveryAnalysisAgentOutput {
  schemaVersion: typeof DISCOVERY_ANALYSIS_SCHEMA_VERSION;
  discoveries: AnalysisDiscovery[];
}

// --- Planning side (scene-architect) -------------------------------------------------------------

/** How one fact is shown. There is no fixed catalogue. */
export type DiscoveryVisualIntent =
  /** Reuse the asset of a story entity (no new requirement). */
  | { kind: 'story-entity'; entitySlug: string; heightMeters: number }
  /** Composable procedural shape such as `crescent+star`; built by the runtime, never generated. */
  | { kind: 'procedural'; shape: string; color: string; heightMeters: number }
  /** A Meshy-generated model. */
  | { kind: 'generate'; prompt: string; heightMeters: number };

export type DiscoveryLayoutHint = 'radial' | 'row';

export interface DiscoveryIntent {
  /** Must match the `entityRef` of an analysis discovery. */
  entityRef: string;
  /** Exactly three entries, `factIndex` 0..2, one visual per fact. */
  facts: Array<{ factIndex: number; visual: DiscoveryVisualIntent }>;
  /** Display height of the centre (original) model; defaults to the story entity height. */
  centerHeightMeters?: number;
  layoutHint?: DiscoveryLayoutHint;
}

/** Output of the architect in discovery mode: only discoveries. */
export interface DiscoveryPlanAgentOutput {
  schemaVersion: typeof DISCOVERY_PLAN_SCHEMA_VERSION;
  discoveries: DiscoveryIntent[];
}

// --- Compiled output -----------------------------------------------------------------------------

/**
 * A discovery-only visual, kept apart from story entities. The compiler assigns `id` (prefix
 * `d-`, never equal to a story slug or story asset id); `assetId` equals `id`.
 */
export interface DiscoveryEntity {
  id: string;
  label: string;
  assetId: string;
  source: AssetRequestIntent['source'];
  heightMeters: number;
  role: 'discovery';
}

export interface CompiledDiscoveryFact {
  factIndex: number;
  /** Copied from the analysis, never from the architect. */
  text: string;
  qualifier: boolean;
  visualConcept: DiscoveryVisualConcept;
  source: 'supplemental';
  visual: {
    /** A `DiscoveryEntity.assetId`, or a story asset id when the visual reuses a story entity. */
    assetId: string;
    /** True when `assetId` is a story asset (reused, not a discovery entity). */
    storyAsset: boolean;
    heightMeters: number;
  };
}

export interface CompiledDiscovery {
  /** `discovery-<entityRef>` */
  id: string;
  word: string;
  entityRef: string;
  facts: CompiledDiscoveryFact[];
  centerHeightMeters?: number;
  layoutHint: DiscoveryLayoutHint;
}
