// Page reading and visual-context contracts (Parent Companion). Types and plain constants only.

export type VisualKind = 'character' | 'object' | 'environment';

/** Factual illustration attributes; every field is optional. */
export interface VisualAttributes {
  colors?: string[];
  size?: string;
  features?: string[];
}

export interface PageReadSentence {
  text: string;
  blockIndex?: number;
}

export interface PageReadVisual {
  subject: string;
  kind: VisualKind;
  attributes: VisualAttributes;
  setting?: string;
  /** 0 to 1. */
  confidence: number;
}

export interface PageReadResult {
  sentences: PageReadSentence[];
  visuals: PageReadVisual[];
  warnings: string[];
}

export const PAGE_READ_LIMITS = {
  maxSentences: 12,
  maxSentenceChars: 400,
  maxVisuals: 20,
  maxSubjectChars: 80,
  maxAttributeChars: 60,
  maxListItems: 6,
  maxSettingChars: 120,
  maxWarnings: 10,
  maxWarningChars: 200,
} as const;

/** Upload limits for the page image endpoint. */
export const UPLOAD_LIMITS = {
  maxImageBytes: 8 * 1024 * 1024,
  maxRequestBytes: 12 * 1024 * 1024,
} as const;

/** Where an appearance comes from and whether a parent confirmed it. */
export interface Appearance {
  text: string;
  source: 'illustration' | 'parent';
  confirmed: boolean;
}

export interface VisualContextEntry {
  subject: string;
  kind: VisualKind;
  attributes: VisualAttributes;
  setting?: string;
  source: 'illustration' | 'parent';
  confirmed: boolean;
}

export interface VisualContext {
  entries: VisualContextEntry[];
}

export const VISUAL_CONTEXT_LIMITS = {
  maxEntries: 20,
  maxAppearanceChars: 200,
  maxBytes: 32 * 1024,
} as const;
