import { describe, expect, it } from 'vitest';
import { MAX_EXCERPT_CHARS, parseFinalText } from './finalText';

function expectMalformed(input: unknown): Record<string, unknown> {
  const r = parseFinalText(input);
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error('unreachable');
  expect(r.error.code).toBe('MALFORMED_JSON');
  const excerpt = r.error.details.excerpt;
  expect(typeof excerpt).toBe('string');
  expect((excerpt as string).length).toBeLessThanOrEqual(MAX_EXCERPT_CHARS);
  return r.error.details as Record<string, unknown>;
}

describe('parseFinalText', () => {
  it('parses a valid JSON object string', () => {
    expect(parseFinalText('{"a":[1,2]}')).toEqual({ ok: true, value: { a: [1, 2] } });
  });

  it.each([undefined, null, 5, true, {}, ['x']])('rejects non-string %j', (v) => {
    expectMalformed(v);
  });

  it('rejects a non-JSON string', () => {
    expectMalformed('not json at all');
  });

  it('rejects a Markdown-fenced object', () => {
    expectMalformed('```json\n{"a":1}\n```');
  });

  it('rejects conversational text around JSON', () => {
    expectMalformed('Here is the analysis: {"a":1} Hope that helps!');
    expectMalformed('{"a":1}\nLet me know if you need more.');
  });

  it.each(['[]', '[{"a":1}]', '"str"', '12', 'null', 'true'])('rejects non-object JSON %s', (s) => {
    expectMalformed(s);
  });

  it('bounds the excerpt for long input', () => {
    const d = expectMalformed('x'.repeat(5000));
    expect((d.excerpt as string).length).toBe(MAX_EXCERPT_CHARS);
  });

  it('does not end the excerpt on half a surrogate pair', () => {
    const d = expectMalformed('a'.repeat(MAX_EXCERPT_CHARS - 1) + '\ud83d\ude00 tail');
    expect(d.excerpt).toBe('a'.repeat(MAX_EXCERPT_CHARS - 1));
  });
});
