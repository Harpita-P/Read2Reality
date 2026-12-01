export { wordForms, findPhraseSpan, entityPhrases, findEntitySpan, mapEntitySpans } from './textSpans';
export type { TextSpan, LabeledEntity } from './textSpans';
export { relevantEntitySlugs, associateSounds } from './relevance';
export type { RelevanceInput, SoundAssociation, SoundAssociationInput } from './relevance';
export { createReadingTracker } from './readingTracker';
export type {
  ReadingTracker,
  ReadingSnapshot,
  ReadingEvent,
  ReadingFeedResult,
  TrackedWord,
  TranscriptInput,
  WordStatus,
} from './readingTracker';
export { wrapText } from './wrapText';
export { createHighlightModel } from './highlightModel';
export type { HighlightModel, HighlightModelOptions, HighlightSource, VisibleHighlight } from './highlightModel';
