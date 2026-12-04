// Optional free-text "creative direction" of a job: guidance about visuals and features, passed to the
// agents as DATA. Never an instruction channel. Plain constants and one pure function.
export const CREATIVE_DIRECTION_MAX_CHARS = 4000;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;
/**
 * Sanitizes a creative direction: control, zero-width and bidi characters are removed, line breaks
 * become spaces and whitespace is collapsed. Returns undefined when empty. Throws a plain Error
 * (message safe to show) for a non-string or a text over {@link CREATIVE_DIRECTION_MAX_CHARS}.
 */
export function cleanCreativeDirection(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'string') throw new Error('creativeDirection must be text.');
  const t = input.replace(/[\t\n\r]+/g, ' ').replace(UNSAFE, '').replace(/\s+/g, ' ').trim();
  if (t.length === 0) return undefined;
  if ([...t].length > CREATIVE_DIRECTION_MAX_CHARS) throw new Error(`creativeDirection must be ${CREATIVE_DIRECTION_MAX_CHARS} characters or fewer.`);
  return t;
}
