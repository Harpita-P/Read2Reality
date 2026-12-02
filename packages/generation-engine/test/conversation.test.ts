import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  AGENT_OUTPUT_SCHEMA_VERSION,
  CHARACTER_PERSONAS_SCHEMA_VERSION,
  CONVERSATION_CONFIG,
  type AvailableVoice,
  type StorybookAnalysis,
} from '@wonderpages/shared';
import { validateAgentOutput } from '../src/analysis/validator';
import { segmentStory } from '../src/analysis/segmenter';
import { containsBannedTerm, containsUrl, asksPersonalInfo, validateAnswer } from '../src/conversation/answer';
import { introducesAsGroup, planPersonas, validatePersonas, withDefaultVoiceSpeed } from '../src/conversation/personas';
import { FakeProcessRunner } from './support/fakeProcessRunner';

const STORY = 'Pip the parrot hung from a branch. A red ball sat below.';
const sentences = segmentStory(STORY);
const entity = (slug: string, kind: 'character' | 'object', extra: object = {}) => ({
  slug,
  label: slug,
  kind,
  visualDescription: `a ${slug}`,
  descriptionSource: 'text' as const,
  firstSentenceId: 's1',
  sentenceIds: ['s1'],
  ...extra,
});
const agentOutput = (entities: unknown[]) => ({
  schemaVersion: AGENT_OUTPUT_SCHEMA_VERSION,
  sentences: sentences.map((s) => ({ id: s.id, index: s.index, entitySlugs: entities.length && s.id === 's1' ? (entities as Array<{ slug: string }>).map((e) => e.slug) : [], actions: [] })),
  entities: entities.map((e) => ({ ...(e as object), sentenceIds: ['s1'] })),
  vocabulary: [],
  warnings: [],
});

describe('characterEligibility in analysis validation', () => {
  const ok = (entities: unknown[]) => validateAgentOutput(agentOutput(entities), sentences);
  it('accepts old analyses without the flag and entities with a valid flag', () => {
    expect(ok([entity('parrot', 'character')]).ok).toBe(true);
    expect(ok([entity('parrot', 'character', { characterEligibility: { eligible: true, reason: 'a living bird' } })]).ok).toBe(true);
  });
  it('rejects a malformed flag', () => {
    expect(ok([entity('parrot', 'character', { characterEligibility: { eligible: 'yes', reason: 'x' } })]).ok).toBe(false);
    expect(ok([entity('parrot', 'character', { characterEligibility: { eligible: true } })]).ok).toBe(false);
    expect(ok([entity('parrot', 'character', { characterEligibility: { eligible: true, reason: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen' } })]).ok).toBe(false);
  });
});

const analysis = {
  schemaVersion: 'storybook-analysis.v1',
  sentences: sentences.map((s) => ({ id: s.id, index: s.index, entitySlugs: [], actions: [], text: s.text, sourceRange: s.sourceRange })),
  entities: [
    entity('parrot', 'character', { characterEligibility: { eligible: true, reason: 'a living bird' } }),
    entity('ball', 'object', { characterEligibility: { eligible: false, reason: 'an ordinary toy' } }),
    entity('branch', 'object'),
  ],
  vocabulary: [],
  warnings: [],
} as unknown as StorybookAnalysis;
const voices: AvailableVoice[] = [{ voiceId: 'v1' }, { voiceId: 'v2' }];
const persona = (over: Record<string, unknown> = {}, voice: Record<string, unknown> = {}) => ({
  entityRef: 'parrot',
  name: 'Pip',
  storyContext: 'A parrot hanging from a branch.',
  attributes: ['colourful'],
  personality: 'curious and gentle',
  style: 'short warm sentences',
  knowledgeDomains: ['perching'],
  boundaries: ['personal questions'],
  voice: { voiceId: 'v1', modelId: 'm', description: 'bright', settings: { speed: 0.95, stability: 0.5, similarityBoost: 0.75, style: 0.3 }, ...voice },
  greeting: 'Hi, I am Pip! Do you have a question for me?',
  ...over,
});
const run = (personas: unknown[], v = voices) => validatePersonas({ schemaVersion: CHARACTER_PERSONAS_SCHEMA_VERSION, personas }, { analysis, voices: v });
const codes = (r: ReturnType<typeof run>) => (r.ok ? [] : r.issues.map((i) => i.code));

describe('validatePersonas', () => {
  it('accepts a valid persona', () => {
    expect(run([persona()]).ok).toBe(true);
  });
  it('rejects unknown, ineligible and duplicate entities; unflagged objects are not candidates', () => {
    expect(codes(run([persona({ entityRef: 'ghost' })]))).toContain('PERSONA_ENTITY_UNKNOWN');
    expect(codes(run([persona({ entityRef: 'ball', name: undefined })]))).toContain('PERSONA_NOT_ELIGIBLE');
    expect(codes(run([persona({ entityRef: 'branch', name: undefined })]))).toContain('PERSONA_NOT_ELIGIBLE');
    expect(codes(run([persona(), persona({}, { voiceId: 'v2' })]))).toContain('PERSONA_DUPLICATE');
  });
  it('rejects the narrator voice for a character', () => {
    const r = validatePersonas({ schemaVersion: CHARACTER_PERSONAS_SCHEMA_VERSION, personas: [persona()] }, { analysis, voices, narratorVoiceId: 'v1' });
    expect(r.ok ? [] : r.issues.map((i) => i.code)).toContain('PERSONA_VOICE_NARRATOR');
    expect(validatePersonas({ schemaVersion: CHARACTER_PERSONAS_SCHEMA_VERSION, personas: [persona({}, { voiceId: 'v2' })] }, { analysis, voices, narratorVoiceId: 'v1' }).ok).toBe(true);
  });
  it('limits the greeting to 25 words', () => {
    const w = (n: number) => Array.from({ length: n }, () => 'hi').join(' ');
    expect(run([persona({ greeting: w(25) })]).ok).toBe(true);
    expect(codes(run([persona({ greeting: w(26) })]))).toContain('PERSONA_GREETING_LENGTH');
  });
  it('rejects a plural self-introduction in new greetings and sets the default speed', () => {
    expect(codes(run([persona({ greeting: 'Hello, friend! We are the little black bats. Do you have a question for me?' })]))).toContain('PERSONA_GREETING_PLURAL');
    expect(codes(run([persona({ greeting: "We're so happy to see you! Ask me anything." })]))).toContain('PERSONA_GREETING_PLURAL');
    expect(run([persona({ greeting: "Hello! I'm a little black bat. Do you have a question for me?" })].slice(0, 1)).ok).toBe(true);
    expect(introducesAsGroup('We are here')).toBe(true);
    expect(withDefaultVoiceSpeed([persona() as never])[0]!.voice.settings.speed).toBe(0.75);
  });
  it('requires a name from the story, no banned terms, known voices and in-range settings', () => {
    expect(codes(run([persona({ name: 'Zorro' })]))).toContain('PERSONA_NAME_NOT_IN_STORY');
    expect(run([persona({ name: undefined })]).ok).toBe(true);
    expect(codes(run([persona({ personality: 'likes to kill' })]))).toContain('PERSONA_BANNED_TERM');
    expect(codes(run([persona({}, { voiceId: 'nope' })]))).toContain('PERSONA_VOICE_UNKNOWN');
    expect(codes(run([persona({}, { settings: { speed: 1.5, stability: 0.5, similarityBoost: 0.5, style: 0.5 } })]))).toContain('PERSONA_SETTINGS_RANGE');
    expect(codes(run([persona({}, { settings: { speed: 1, stability: 2, similarityBoost: 0.5, style: 0.5 } })]))).toContain('PERSONA_SETTINGS_RANGE');
  });
  it('rejects a repeated voice while others are free and only warns when voices run out', () => {
    const two = { ...analysis, entities: [analysis.entities[0]!, { ...analysis.entities[2]!, characterEligibility: { eligible: true, reason: 'a talking branch' } }] } as StorybookAnalysis;
    const mk = (v: AvailableVoice[]) =>
      validatePersonas({ schemaVersion: CHARACTER_PERSONAS_SCHEMA_VERSION, personas: [persona(), persona({ entityRef: 'branch', name: undefined })] }, { analysis: two, voices: v });
    const rejected = mk(voices);
    expect(rejected.ok ? [] : rejected.issues.map((i) => i.code)).toContain('PERSONA_VOICE_DUPLICATE');
    const warned = mk([{ voiceId: 'v1' }]);
    expect(warned.ok && warned.warnings.length).toBe(1);
  });
});

describe('planPersonas', () => {
  it('refuses an ineligible --only entity without calling the agent', async () => {
    const runner = new FakeProcessRunner();
    const r = await planPersonas(analysis, { voices, only: ['ball'], runner });
    expect(r.ok).toBe(false);
    expect(runner.startCount).toBe(0);
  });
});

describe('agent configs', () => {
  for (const name of ['character-persona-designer', 'character-conversation']) {
    it(`${name} has no tools and denies every capability`, () => {
      const c = JSON.parse(readFileSync(resolve(__dirname, `../../../.kiro/agents/${name}.json`), 'utf8')) as {
        tools: unknown;
        includeMcpJson: unknown;
        permissions: { rules: Array<{ capability: string; effect: string }> };
      };
      expect(c.tools).toEqual([]);
      expect(c.includeMcpJson).toBe(false);
      expect(c.permissions.rules.map((r) => r.capability).sort()).toEqual(['fs_write', 'mcp', 'shell', 'subagent', 'web_fetch', 'web_search']);
    });
  }
});

describe('validateAnswer', () => {
  const words = (n: number, end = '') => Array.from({ length: n }, () => 'I').join(' ') + end;
  it('accepts a short first-person answer and collapses whitespace', () => {
    expect(validateAnswer('  I hang   upside down\n to rest!  ')).toEqual({ ok: true, answer: 'I hang upside down to rest!', truncated: false });
  });
  it('rejects empty answers', () => {
    expect(validateAnswer('   ')).toEqual({ ok: false, reason: 'EMPTY' });
    expect(validateAnswer(undefined)).toEqual({ ok: false, reason: 'EMPTY' });
  });
  it('truncates an over-long answer at a sentence boundary, else rejects', () => {
    const long = `I like seeds. ${words(30)}`;
    expect(validateAnswer(long)).toEqual({ ok: true, answer: 'I like seeds.', truncated: true });
    expect(validateAnswer(words(30))).toEqual({ ok: false, reason: 'TOO_LONG' });
  });
  it('rejects URLs, banned terms and personal-information requests', () => {
    expect(validateAnswer('I love www.example.com')).toEqual({ ok: false, reason: 'URL' });
    expect(validateAnswer('I can mail me@x.org')).toEqual({ ok: false, reason: 'URL' });
    expect(validateAnswer('I think the weapon is big')).toEqual({ ok: false, reason: 'BANNED_TERM' });
    expect(validateAnswer("I am Pip! What's your name?")).toEqual({ ok: false, reason: 'PERSONAL_INFO' });
    expect(validateAnswer('I wonder, where do you live?')).toEqual({ ok: false, reason: 'PERSONAL_INFO' });
  });
  it('rejects answers that are not in first person', () => {
    expect(validateAnswer('Parrots eat seeds.')).toEqual({ ok: false, reason: 'NOT_FIRST_PERSON' });
  });
});

describe('Feature: character-conversations, Property 1: Accepted answers are safe and short', () => {
  /** **Validates: Requirements 6.5, 6.6** */
  const wordish = fc.constantFrom('I', 'my', 'me', 'am', 'Pip', 'seeds', 'kill', 'password', 'www.a.com', 'a@b.c', 'tree.', 'fun!', 'why?', "what's", 'your', 'name?', 'where', 'do', 'you', 'live', 'how', 'old', 'are', 'tell', 'me', 'war');
  const text = fc.oneof(fc.string({ maxLength: 300 }), fc.array(wordish, { maxLength: 60 }).map((w) => w.join(' ')));
  it('accepted answers are non-empty, at most 25 words, and free of URLs, banned terms and personal-info requests', () => {
    fc.assert(
      fc.property(text, (input) => {
        const r = validateAnswer(input);
        if (!r.ok) return true;
        const n = r.answer.split(/\s+/).filter(Boolean).length;
        const truncatedOk = !r.truncated || /[.!?]["')\]\u201d\u2019]*$/.test(r.answer);
        return (
          r.answer.length > 0 &&
          n <= CONVERSATION_CONFIG.maxAnswerWords &&
          !containsUrl(r.answer) &&
          !/https?:|www\.|@/i.test(r.answer) &&
          !containsBannedTerm(r.answer) &&
          !/\b(kill|password|war)\b/i.test(r.answer) &&
          !asksPersonalInfo(r.answer) &&
          !/where do you live|how old are you/i.test(r.answer) &&
          truncatedOk
        );
      }),
      { numRuns: 300 },
    );
  });
});
