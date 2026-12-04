// Shared across all packages. No runtime dependencies.

export interface SceneGraph {
  entities: SceneEntity[];
}

export interface SceneEntity {
  slug: string;           // stable semantic identifier → entityId
  label: string;          // human-readable display name
  assetUrl: string;       // relative URL resolved against VITE_ASSET_BASE_URL
  interactionType: 'poke' | 'grab' | 'none';
  position: Vector3Like;
  rotation: EulerLike;
  scale: number;
  fitHeight?: number;     // metres; normalize the model to this height at load time
  /** Number of instances to show in a row (1-6). Absent means 1. */
  instanceCount?: number;
  /** Planned footprint in metres; for several instances, `widthMeters` spans the whole row. */
  footprint?: { widthMeters: number; depthMeters: number };
  /** Per-instance model URLs (index order; "" or missing = `assetUrl`). Absent: every instance shares `assetUrl`. */
  instanceAssetUrls?: string[];
  /** Ambient procedural effects (no asset, no cost), e.g. `sleeping-z`. */
  effects?: string[];
}

export interface SessionState {
  sessionId: string;
  bookId: string;
  pageIndex: number;
  startedAt: string;      // ISO 8601
}

export interface VocabularyEntry {
  slug: string;
  label: string;
  seenAt: string[];       // ISO 8601 timestamps
}

export type Vector3Like = { x: number; y: number; z: number };
export type EulerLike   = { x: number; y: number; z: number; order?: string };

export * from './storybook-analysis';
export * from './scene-plan';
export * from './generation';
export * from './activity-result';
export * from './discovery';
export * from './conversation';
export * from './page-reader';
export * from './jobs';
export * from './vocabulary-progress';
export * from './book-meta';
export * from './creative-direction';
