// `plan-narration`: adds Read Aloud narration requirements to an existing page without touching the
// story, discovery or sound requirements. Records the requirements as pending and reports the cost.
import { creditsPerCharacter, type NarrationConfig } from '@wonderpages/shared';
import { type Ledger, registerRequirement } from './ledger';
import { narrationConfigFile, narrationRequirements, readRecordedNarration, recordNarrationConfig, resolveNarrationConfig } from './narration';
import { readPersonas } from './conversationRequirements';
import { readPlan } from './page';
import { GenerationError, type Paths } from './paths';
import { readRunConfig } from './runConfig';
import { cachedFileOk } from './steps';
export interface NarrationReport {
  bookId: string;
  pageId: string;
  voiceId: string;
  modelId: string;
  outputFormat: string;
  speed?: number;
  sentences: { sentenceId: string; text: string; characters: number; key: string; status: string; cached: boolean }[];
  totalCharacters: number;
  /** Characters that still need a provider call (not already cached). */
  charactersToGenerate: number;
  creditsPerCharacter: number;
  estimatedCredits: number;
  nextCommands: string[];
}
export function planNarrationForPage(paths: Paths, pageId: string, ledger: Ledger, overrides: Partial<NarrationConfig> = {}): NarrationReport {
  const plan = readPlan(paths, pageId);
  if (plan.sentences.length === 0) throw new GenerationError('EMPTY_PLAN', 'The page plan has no sentences.');
  // Precedence: defaults < run.json narrator < the page's recorded narration.json < explicit overrides.
  // A page that already has a recorded narrator keeps it when the defaults later change.
  // Symmetric to the persona rule: a newly chosen narrator voice must not be a character voice of the page.
  if (overrides.voiceId !== undefined && readPersonas(paths, pageId)?.personas.some((p) => p.voice.voiceId === overrides.voiceId)) {
    throw new GenerationError('NARRATOR_VOICE_CHARACTER', 'The narrator voice must differ from every character voice of this page; pick another voice.');
  }
  const run = readRunConfig(paths, ledger.bookId).narration;
  const recorded = readRecordedNarration(paths, pageId);
  const base = recorded ? { ...run, ...recorded, settings: { ...run?.settings, ...recorded.settings } } : run;
  const config = resolveNarrationConfig(base, overrides);
  const n = narrationRequirements(ledger.bookId, plan, config);
  const entries = ledger.update((l) => n.generated.map((r) => ({ key: r.key, e: registerRequirement(l, r.key, r.inputs, pageId) })));
  recordNarrationConfig(paths, pageId, config);
  const status = new Map(entries.map(({ key, e }) => [key, { status: e.status, cached: e.status === 'succeeded' && cachedFileOk(e) }]));
  const sentences = plan.sentences.map((s) => {
    const key = n.keyBySentence[s.sentenceId]!;
    return { sentenceId: s.sentenceId, text: s.text, characters: s.text.length, key, status: status.get(key)!.status, cached: status.get(key)!.cached };
  });
  const distinct = n.generated.map((r) => ({ key: r.key, chars: (r.inputs as { text: string }).text.length, cached: status.get(r.key)!.cached }));
  const totalCharacters = distinct.reduce((a, d) => a + d.chars, 0);
  const charactersToGenerate = distinct.filter((d) => !d.cached).reduce((a, d) => a + d.chars, 0);
  const rate = creditsPerCharacter(config.modelId);
  const b = ledger.bookId;
  return {
    bookId: b,
    pageId,
    voiceId: config.voiceId,
    modelId: config.modelId,
    outputFormat: config.outputFormat,
    ...(config.settings?.speed !== undefined ? { speed: config.settings.speed } : {}),
    sentences,
    totalCharacters,
    charactersToGenerate,
    creditsPerCharacter: rate,
    estimatedCredits: charactersToGenerate * rate,
    nextCommands: [
      `npm run generation -- budget --book ${b} --narration-characters ${charactersToGenerate}`,
      `npm run generation -- approve --book ${b} --narration`,
      `npm run generation -- direct --book ${b} --page ${pageId}`,
    ],
  };
}
export const narrationConfigPath = narrationConfigFile;
export function formatNarrationReport(r: NarrationReport): string {
  return [
    `Narration for ${r.bookId}/${r.pageId}: voice ${r.voiceId}, model ${r.modelId}, ${r.outputFormat}${r.speed !== undefined ? `, speed ${r.speed}` : ''}`,
    ...r.sentences.map((s) => `  ${s.sentenceId}: ${s.characters} chars${s.cached ? ' (cached)' : ''} "${s.text}"`),
    `Total ${r.totalCharacters} characters; ${r.charactersToGenerate} to generate x ${r.creditsPerCharacter} credit/char = ~${r.estimatedCredits} ElevenLabs credits.`,
    'Next:',
    ...r.nextCommands.map((c) => `  ${c}`),
  ].join('\n');
}
