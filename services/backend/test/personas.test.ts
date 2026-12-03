// Talk to the Story generation integration: greeting and fallback requirements, plan-personas report,
// the conversation approval and run.json switches, packaging and Crew submit verification. A fake
// planner and fake voices stand in for Kiro inference and ElevenLabs; nothing paid or networked runs.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateExperiencePackage } from '@wonderpages/xr-behaviors';
import {
  CHARACTER_PERSONAS_SCHEMA_VERSION,
  CONVERSATION_CONFIG,
  type AvailableVoice,
  type CharacterPersona,
  type ExperiencePackage,
  type ScenePlan,
  type StorybookAnalysis,
} from '@wonderpages/shared';
import { conversationPlanned, readPersonas } from '../src/generation/conversationRequirements';
import { Ledger, totals } from '../src/generation/ledger';
import { estimateWordTimings, narrationHash, pageRequirements } from '../src/generation/narration';
import { buildPackage } from '../src/generation/packaging';
import { recordAnalysis, recordPlan, recordStory } from '../src/generation/page';
import { bookPaths } from '../src/generation/paths';
import { personaDispatchSeed, personaReportFile, planPersonasForPage, submitPersonas, voiceListHash } from '../src/generation/personas';
import { requirementsFromPlan } from '../src/generation/requirements';
import { defaultRunConfig, isConversationEnabled, readConversationConfig, readRunConfig, setConversationApproval, setConversationEnabled, writeRunConfig } from '../src/generation/runConfig';
import { runNarrationStep, type StepContext } from '../src/generation/steps';

const repo = join(__dirname, '..', '..', '..');
const fx = (n: string) => join(repo, 'packages/generation-engine/test/fixtures/live-pipeline', n);
const farmPlan = JSON.parse(readFileSync(fx('farm-scene-plan.json'), 'utf8')) as ScenePlan;
const farmAnalysis = JSON.parse(readFileSync(fx('farm-analysis.json'), 'utf8')) as StorybookAnalysis;
const BOOK = 'farm-book';
const PAGE = 'page-1';
const VOICES: AvailableVoice[] = [
  { voiceId: 'v-bat', name: 'Bella', description: 'soft and curious' },
  { voiceId: 'v-hen', name: 'Dot', description: 'warm and clucky' },
];
const persona = (slug: string, voiceId: string, greeting = `Hi, I am the ${slug}! Ask me anything.`): CharacterPersona => ({
  entityRef: slug,
  storyContext: `The ${slug} is in the farm story.`,
  attributes: ['small'],
  personality: 'gentle and curious',
  style: 'short, kind sentences',
  knowledgeDomains: ['farm life'],
  boundaries: ['no personal questions'],
  voice: { voiceId, modelId: 'eleven_multilingual_v2', description: 'soft voice', settings: { speed: 0.95, stability: 0.5, similarityBoost: 0.75, style: 0.3 } },
  greeting,
});
const fakePlan = (personas: CharacterPersona[]) => async () => ({
  ok: true as const,
  personas,
  warnings: [],
  metrics: { durationMs: 1, inputChars: 1, sentenceCount: 1, entityCount: 1, vocabularyCount: 0, attempts: 1 },
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wp-personas-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup() {
  const paths = bookPaths(dir, BOOK);
  const ledger = new Ledger(paths.ledger, paths.lock, BOOK);
  writeRunConfig(paths, defaultRunConfig(BOOK));
  recordStory(paths, PAGE, 'The hens were sleeping on their nests.');
  recordAnalysis(paths, PAGE, farmAnalysis);
  recordPlan(paths, PAGE, farmPlan, ledger);
  return { paths, ledger };
}

describe('greeting and fallback requirements', () => {
  it('dedupe by text+voice+model+settings and leave every other key unchanged', () => {
    const base = requirementsFromPlan(BOOK, farmPlan).generated.map((r) => r.key);
    const a = persona('bat', 'v-bat');
    const b = persona('hen', 'v-bat', a.greeting); // same voice and settings, same greeting text
    const planned = conversationPlanned(BOOK, [a, b]);
    // One shared greeting key and one shared fallback key.
    expect(planned).toHaveLength(2);
    expect(planned.map((r) => r.role).sort()).toEqual(['fallback', 'greeting']);
    expect(planned.find((r) => r.role === 'fallback')!.inputs).toMatchObject({ kind: 'narration', text: CONVERSATION_CONFIG.fallbackAnswer, role: 'fallback', characterId: 'bat' });
    const k = planned[0]!;
    expect(k.key).toBe(`${BOOK}:narration:${narrationHash(k.inputs as Parameters<typeof narrationHash>[0])}`);
    // A different voice gives a different key; story keys never appear among character keys.
    expect(conversationPlanned(BOOK, [persona('bat', 'v-hen')])[0]!.key).not.toBe(conversationPlanned(BOOK, [a])[0]!.key);
    for (const r of planned) expect(base).not.toContain(r.key);
  });
});

describe('plan-personas', () => {
  it('writes personas and the cost report, registers pending requirements and keeps other keys', async () => {
    const { paths, ledger } = setup();
    const keysBefore = pageRequirements(paths, BOOK, PAGE, farmPlan).map((r) => r.key);
    const planFile = readFileSync(join(paths.page(PAGE), 'plan.json'), 'utf8');
    const p = persona('bat', 'v-bat');
    const report = await planPersonasForPage(paths, PAGE, ledger, { only: ['bat'], voices: VOICES, plan: fakePlan([p]) });
    expect(readPersonas(paths, PAGE)!.personas).toEqual([p]);
    expect(report.characters).toHaveLength(1);
    expect(report.characters[0]).toMatchObject({ entityRef: 'bat', voice: { voiceId: 'v-bat', name: 'Bella' }, greetingWords: 8, greetingCharacters: p.greeting.length, fallbackCharacters: CONVERSATION_CONFIG.fallbackAnswer.length });
    expect(report.charactersToGenerate).toBe(p.greeting.length + CONVERSATION_CONFIG.fallbackAnswer.length);
    expect(report.estimatedCredits).toBe(report.charactersToGenerate);
    expect(report.proposedBudget.maxConversationTtsCharacters).toBe(report.charactersToGenerate + CONVERSATION_CONFIG.defaultBudgets.maxConversationTtsCharacters);
    expect(report.nextCommands.join('\n')).toContain('approve --book farm-book --conversation');
    expect(JSON.parse(readFileSync(personaReportFile(paths, PAGE), 'utf8')).characters).toHaveLength(1);
    // Registered as pending narration entries; the story, plan and queue keys did not change.
    const entries = Object.values(ledger.read().entries).filter((e) => e.kind === 'narration');
    expect(entries.map((e) => e.status)).toEqual(['pending', 'pending']);
    expect(pageRequirements(paths, BOOK, PAGE, farmPlan).map((r) => r.key)).toEqual(keysBefore); // not approved yet
    expect(readFileSync(join(paths.page(PAGE), 'plan.json'), 'utf8')).toBe(planFile);
    // After approval the lines join the queue after all existing requirements.
    const c = readRunConfig(paths, BOOK);
    setConversationApproval(c, true);
    writeRunConfig(paths, c);
    const after = pageRequirements(paths, BOOK, PAGE, farmPlan);
    expect(after.map((r) => r.key).slice(0, keysBefore.length)).toEqual(keysBefore);
    expect(after.slice(keysBefore.length).map((r) => r.role).sort()).toEqual(['fallback', 'greeting']);
  });

  it('a dry run writes only sidecar files', async () => {
    const { paths, ledger } = setup();
    await planPersonasForPage(paths, PAGE, ledger, { dryRun: true, voices: VOICES, plan: fakePlan([persona('bat', 'v-bat')]) });
    expect(readPersonas(paths, PAGE)).toBeUndefined();
    expect(existsSync(join(paths.page(PAGE), 'personas.dry-run.json'))).toBe(true);
    expect(Object.values(ledger.read().entries).some((e) => e.kind === 'narration')).toBe(false);
  });

  it('keeps one persona per page; a later --only run replaces it', async () => {
    const { paths, ledger } = setup();
    await planPersonasForPage(paths, PAGE, ledger, { voices: VOICES, plan: fakePlan([persona('bat', 'v-bat'), persona('hen', 'v-hen')]) });
    await planPersonasForPage(paths, PAGE, ledger, { only: ['bat'], voices: VOICES, plan: fakePlan([persona('bat', 'v-bat', 'Hello, I am Bat. Ask me why I hang!')]) });
    const stored = readPersonas(paths, PAGE)!.personas;
    expect(stored.map((p) => p.entityRef)).toEqual(['bat']);
    expect(stored.find((p) => p.entityRef === 'bat')!.greeting).toContain('Ask me why');
  });
});

describe('conversation approval, budget and switches', () => {
  it('enable and disable write enabledPages in run.json', () => {
    const { paths } = setup();
    expect(isConversationEnabled(paths, PAGE)).toBe(false);
    setConversationEnabled(paths, BOOK, PAGE, true);
    expect(JSON.parse(readFileSync(paths.runConfig, 'utf8')).conversation).toMatchObject({ enabled: true, enabledPages: [PAGE] });
    expect(isConversationEnabled(paths, PAGE)).toBe(true);
    expect(readConversationConfig(paths).maxConversationTtsCharacters).toBe(CONVERSATION_CONFIG.defaultBudgets.maxConversationTtsCharacters);
    setConversationEnabled(paths, BOOK, PAGE, false);
    expect(readConversationConfig(paths)).toMatchObject({ enabled: false, enabledPages: [] });
  });

  it('greetings need the conversation approval (not the narration one) and count against its budget', async () => {
    const { paths, ledger } = setup();
    await planPersonasForPage(paths, PAGE, ledger, { voices: VOICES, plan: fakePlan([persona('bat', 'v-bat')]) });
    const key = conversationPlanned(BOOK, [persona('bat', 'v-bat')]).find((r) => r.role === 'greeting')!.key;
    const config = readRunConfig(paths, BOOK);
    config.approvals.narration = true; // the narration approval must not unlock conversation lines
    config.budget.maxNarrationCharacters = 10_000;
    const ctx: StepContext = { paths, ledger, config, narration: () => ({ synthesize: async () => ({ audio: new Uint8Array(2048), format: 'mp3' as const, reported: {} }) }) };
    expect(await runNarrationStep(ctx, key)).toMatchObject({ status: 'skipped', code: 'APPROVAL_REQUIRED' });
    setConversationApproval(config, true);
    config.conversation!.maxConversationTtsCharacters = 3;
    expect(await runNarrationStep(ctx, key)).toMatchObject({ status: 'skipped', code: 'BUDGET_EXCEEDED' });
    expect(totals(ledger.read()).narrationSpent).toBe(0);
  });
});

describe('packaging characters', () => {
  it('writes characters with audio, enabled flag and a valid package; packages without characters are unchanged', async () => {
    const { paths, ledger } = setup();
    const startedAt = new Date().toISOString();
    const plain = JSON.parse(JSON.stringify(buildPackage(paths, PAGE, ledger, { mode: 'direct', startedAt }).pkg)) as ExperiencePackage;
    expect(plain.characters).toBeUndefined();
    const p = persona('bat', 'v-bat');
    await planPersonasForPage(paths, PAGE, ledger, { voices: VOICES, plan: fakePlan([p]) });
    // Without audio the character is left out with a warning that keeps the package complete.
    const noAudio = buildPackage(paths, PAGE, ledger, { mode: 'direct', startedAt });
    expect(noAudio.pkg.characters).toBeUndefined();
    expect(noAudio.pkg.report.warnings.some((w) => w.includes('bat greeting audio is unavailable'))).toBe(true);
    // Simulate generated audio in the ledger cache.
    const cache = join(paths.book, 'cache', 'narration');
    mkdirSync(cache, { recursive: true });
    const { createHash } = await import('node:crypto');
    for (const r of conversationPlanned(BOOK, [p])) {
      const f = join(cache, `${r.hash}.mp3`);
      const bytes = Buffer.from(`fake-mp3-${r.hash}`);
      writeFileSync(f, bytes);
      const text = (r.inputs as { text: string }).text;
      ledger.update((l) => {
        const e = l.entries[r.key]!;
        e.status = 'succeeded';
        e.cost.narrationCharacters = text.length;
        e.file = { path: f, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
        e.narration = { durationSeconds: 2, words: estimateWordTimings(text, 2) };
      });
    }
    setConversationEnabled(paths, BOOK, PAGE, true);
    const res = buildPackage(paths, PAGE, ledger, { mode: 'direct', startedAt });
    const pkg = JSON.parse(readFileSync(join(res.dir, 'experience.json'), 'utf8')) as ExperiencePackage;
    expect(pkg.characters).toHaveLength(1);
    const c = pkg.characters![0]!;
    expect(c).toMatchObject({ enabled: true, persona: { entityRef: 'bat' }, greeting: { text: p.greeting, audioPath: 'characters/bat-greeting.mp3', durationSeconds: 2 }, fallback: { text: CONVERSATION_CONFIG.fallbackAnswer, audioPath: 'characters/bat-fallback.mp3' } });
    expect(existsSync(join(res.dir, 'characters', 'bat-greeting.mp3'))).toBe(true);
    expect(pkg.report.conversationCharacters).toBe(p.greeting.length + CONVERSATION_CONFIG.fallbackAnswer.length);
    const codes = (x: unknown) => {
      const r = validateExperiencePackage(x);
      return r.ok ? [] : r.issues.map((i) => `${i.code}:${i.path}`);
    };
    const { characters: _c, ...without } = pkg;
    expect(codes(pkg)).toEqual(codes(without));
  });
});

describe('voice shortlist', () => {
  const MANY: AvailableVoice[] = Array.from({ length: 30 }, (_, i) => ({ voiceId: `v${i}`, name: `Voice ${i}`, description: i === 29 ? 'plain' : 'expressive character voice', labels: { gender: i % 2 ? 'male' : 'female' } }));
  const capture = () => {
    const seen: { voices?: readonly AvailableVoice[] } = {};
    const plan = (async (_a: unknown, o: { voices: readonly AvailableVoice[] }) => {
      seen.voices = o.voices;
      return { ok: true as const, personas: [persona('bat', 'v0')], warnings: [], metrics: { durationMs: 1, inputChars: 1, sentenceCount: 1, entityCount: 1, vocabularyCount: 0, attempts: 1 } };
    }) as unknown as typeof import('@wonderpages/generation-engine').planPersonas;
    return { seen, plan };
  };
  it('gives the designer a shortlist without the narrator and records its hash', async () => {
    const { paths, ledger } = setup();
    const { seen, plan } = capture();
    const report = await planPersonasForPage(paths, PAGE, ledger, { only: ['bat'], voices: MANY, narratorVoiceId: 'v0', plan });
    expect(seen.voices!.length).toBeLessThan(MANY.length);
    expect(seen.voices!.map((x) => x.voiceId)).not.toContain('v0');
    expect(report.voiceListHash).toBe(voiceListHash(seen.voices!));
  });
  it('Crew seed uses the same shortlist and profile, and submit rebuilds it', async () => {
    const { paths, ledger } = setup();
    const home = join(dir, 'crew-home');
    const seed = await personaDispatchSeed(paths, PAGE, { only: ['bat'], voices: MANY });
    expect(seed).toContain('<character_voice_profile>');
    const listed = JSON.parse(seed.match(/<available_voices>\n([\s\S]*?)\n<\/available_voices>/)![1]!) as AvailableVoice[];
    expect(listed.length).toBeLessThan(MANY.length);
    const mid = listed[1]!.voiceId;
    mkdirSync(join(home, 'sessions'), { recursive: true });
    const rows = [{ _type: 'metadata', agent: 'character-persona-designer', project: paths.root }, { role: 'user', content: seed }, { role: 'assistant', content: JSON.stringify({ schemaVersion: CHARACTER_PERSONAS_SCHEMA_VERSION, personas: [persona('bat', mid)] }) }];
    writeFileSync(join(home, 'sessions', 'dashboard_chat-7-1.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    expect(submitPersonas(paths, PAGE, ledger, 'chat-7-1', home).report.characters[0]!.voice.voiceId).toBe(mid);
    expect(readPersonas(paths, PAGE)!.voiceListHash).toBe(voiceListHash(listed));
  });
  it('parent overrides validate against the full account list, not the shortlist', async () => {
    const { paths, ledger } = setup();
    const { seen, plan } = capture();
    await planPersonasForPage(paths, PAGE, ledger, { only: ['bat'], voices: MANY, narratorVoiceId: 'nar', plan });
    const outside = MANY.find((x) => !seen.voices!.some((s) => s.voiceId === x.voiceId))!;
    await planPersonasForPage(paths, PAGE, ledger, { voices: MANY, narratorVoiceId: 'nar', voiceFor: { bat: outside.voiceId } });
    expect(readPersonas(paths, PAGE)!.personas[0]!.voice.voiceId).toBe(outside.voiceId);
    await expect(planPersonasForPage(paths, PAGE, ledger, { voices: MANY, narratorVoiceId: outside.voiceId, voiceFor: { bat: outside.voiceId } })).rejects.toMatchObject({ code: 'PERSONA_VOICE_NARRATOR' });
  });
});
describe('submit_personas', () => {
  const SLOT = 'chat-7-1796105312';
  function transcript(home: string, root: string, prompt: string, reply: string, agent = 'character-persona-designer') {
    mkdirSync(join(home, 'sessions'), { recursive: true });
    const rows = [{ _type: 'metadata', agent, project: root }, { role: 'user', content: prompt }, { role: 'assistant', content: reply }];
    writeFileSync(join(home, 'sessions', `dashboard_${SLOT}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  const reply = (personas: CharacterPersona[]) => JSON.stringify({ schemaVersion: CHARACTER_PERSONAS_SCHEMA_VERSION, personas });

  it('records the personas when the worker received the exact seed', async () => {
    const { paths, ledger } = setup();
    const home = join(dir, 'crew-home');
    const seed = await personaDispatchSeed(paths, PAGE, { only: ['bat'], voices: VOICES });
    expect(seed.startsWith('budget: 10m.\n')).toBe(true);
    transcript(home, paths.root, `[sent by session chat-1-2 via session_send]\n\n${seed}`, reply([persona('bat', 'v-bat')]));
    const r = submitPersonas(paths, PAGE, ledger, SLOT, home);
    expect(r.report.characters.map((c) => c.entityRef)).toEqual(['bat']);
    expect(r.seedSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readPersonas(paths, PAGE)!.personas).toHaveLength(1);
  });

  it('rejects an altered seed, a wrong agent and an invalid persona without recording anything', async () => {
    const { paths, ledger } = setup();
    const home = join(dir, 'crew-home');
    const seed = await personaDispatchSeed(paths, PAGE, { only: ['bat'], voices: VOICES });
    transcript(home, paths.root, seed.replace('bat', 'bats'), reply([persona('bat', 'v-bat')]));
    expect(() => submitPersonas(paths, PAGE, ledger, SLOT, home)).toThrowError(expect.objectContaining({ code: 'SEED_MISMATCH' }));
    transcript(home, paths.root, seed, reply([persona('bat', 'v-bat')]), 'scene-architect');
    expect(() => submitPersonas(paths, PAGE, ledger, SLOT, home)).toThrowError(expect.objectContaining({ code: 'WRONG_WORKER_AGENT' }));
    transcript(home, paths.root, seed, reply([persona('bat', 'not-a-voice')]));
    expect(() => submitPersonas(paths, PAGE, ledger, SLOT, home)).toThrow();
    expect(readPersonas(paths, PAGE)).toBeUndefined();
  });

  it('persona_seed refuses a page without eligible characters', async () => {
    const { paths } = setup();
    recordAnalysis(paths, PAGE, { ...farmAnalysis, entities: farmAnalysis.entities.map((e) => ({ ...e, kind: 'object' as const })) });
    await expect(personaDispatchSeed(paths, PAGE, { voices: VOICES })).rejects.toMatchObject({ code: 'NO_ELIGIBLE_CHARACTERS' });
  });
});
