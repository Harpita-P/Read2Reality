// Parent-given book title and the optional cover image: contracts shared by the API, the generation CLI,
// the companion and the Quest lobby. Plain constants and one pure function; no runtime dependencies.
export const BOOK_TITLE_MAX = 80;
/** Shown wherever a story has no title yet. */
export const BOOK_TITLE_FALLBACK = 'My story';
/**
 * Trims and validates a parent-provided title. Returns the clean title, or undefined when the input is empty.
 * Throws a plain Error (message safe to show) for control characters or a title over {@link BOOK_TITLE_MAX}.
 */
export function cleanBookTitle(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'string') throw new Error('The title must be text.');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(input.trim())) throw new Error('The title cannot contain control characters.');
  const t = input.trim().replace(/\s+/g, ' ');
  if (t.length === 0) return undefined;
  if ([...t].length > BOOK_TITLE_MAX) throw new Error(`The title must be ${BOOK_TITLE_MAX} characters or fewer.`);
  return t;
}
/** Gemini cover image. Prices: https://ai.google.dev/gemini-api/docs/models/<model> (Pricing section), checked 2026-06. */
export const COVER_MODELS: ReadonlyArray<{ id: string; imageUsd: number; imageSize?: '1K' }> = [
  { id: 'gemini-3.1-flash-lite-image', imageUsd: 0.0336, imageSize: '1K' }, // preferred: $30 / 1M image tokens, 1120 tokens at 1K
  { id: 'gemini-2.5-flash-image', imageUsd: 0.039 }, // fallback: $0.039 per image up to 1024x1024
  { id: 'gemini-3.1-flash-image', imageUsd: 0.067, imageSize: '1K' }, // fallback: $0.067 per 1K image
];
/** Headroom over the image price for prompt and thinking tokens (a few thousand tokens at $0.25 to $1.50 per 1M). */
export const COVER_COST_HEADROOM_USD = 0.005;
export const coverEstimateUsd = (imageUsd: number): number => Math.round((imageUsd + COVER_COST_HEADROOM_USD) * 10_000) / 10_000;
/** Estimate for the preferred model; what the approval screen shows and the budget cap is set from. */
export const COVER_ESTIMATE_USD = coverEstimateUsd(COVER_MODELS[0]!.imageUsd);
/** What the Review/Ready/Generate screens and the lobby need to know about a book's cover. */
export type CoverStatus = 'none' | 'new' | 'reused' | 'ready' | 'failed' | 'unavailable';
