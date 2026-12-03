// Deterministic voice profile of the Talk to the Story character, from the validated analysis only.
// Small generic word lists (no per-story data). A field the story does not establish is left out:
// gender and age are never guessed.
import {
  type AnalysisEntity,
  type CharacterRole,
  type CharacterVoiceProfile,
  type StorybookAnalysis,
  type VoiceAgeBand,
  type VoiceGender,
  type VoiceKind,
  type VoiceTone,
} from '@wonderpages/shared';

const set = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean));
const MALE_NOUNS = set('king prince boy man father dad daddy papa grandpa grandfather grandad uncle brother son rooster cockerel bull stallion ram lord emperor gentleman');
const FEMALE_NOUNS = set('queen princess girl woman mother mom mommy mum mummy grandma grandmother granny nana aunt sister daughter hen cow mare ewe lady empress');
const MALE_PRONOUNS = set('he him his himself');
const FEMALE_PRONOUNS = set('she her hers herself');
const CHILD_NOUNS = set('child kid boy girl toddler lad lass');
const YOUNG_WORDS = set('baby infant newborn young little tiny small chick kitten puppy cub duckling lamb calf foal fawn piglet gosling tadpole joey hatchling');
const ELDER_WORDS = set('old older elder elderly aged ancient grandma grandmother grandpa grandfather grandad granny nana');
const ADULT_NOUNS = set('king queen emperor empress mother father mom dad mum man woman lord lady farmer captain chief teacher doctor');
const HUMAN_WORDS = set('child kid boy girl man woman mother father mom dad grandma grandpa grandmother grandfather granny king queen prince princess person people farmer teacher doctor captain baker lady lord');
const CREATURE_WORDS = set('dragon monster fairy robot ghost troll giant elf alien unicorn mermaid wizard witch goblin ogre');
const ANIMAL_BODY = set('fur furry feathers feathered whiskers paws tail wings beak hooves fluffy snout claws');
const AUTHORITY_NOUNS = set('king queen emperor empress captain chief ruler lord lady teacher judge sheriff general leader boss');
const HELPER_NOUNS = set('helper guide teacher doctor nurse friend rescuer');
const HELPER_VERBS = set('help helped helps gave give gives shared share brought carried rescued taught showed fixed saved');
const VILLAIN_WORDS = set('villain witch thief bully ogre troll evil wicked stole steal chased trapped threatened');
const TONES: readonly (readonly [VoiceTone, ReadonlySet<string>])[] = [
  ['gentle', set('gentle kind soft sweet tender caring loving calm friendly')],
  ['grumpy', set('grumpy grouchy cranky gruff angry cross stern')],
  ['brave', set('brave bold fearless courageous hero heroic')],
  ['wise', set('wise clever thoughtful knowing')],
  ['sly', set('sly cunning tricky sneaky mischievous')],
  ['cheerful', set('cheerful happy merry jolly playful giggled laughed excited bouncy lively')],
  ['shy', set('shy timid nervous scared afraid bashful')],
  ['mighty', set('mighty strong huge giant roared booming powerful')],
  ['sleepy', set('sleepy tired yawned drowsy dozed')],
];

// Same rule as isEligibleCandidate in personas.ts (kept local to avoid an import cycle).
const canTalk = (e: AnalysisEntity): boolean => (e.characterEligibility ? e.characterEligibility.eligible : e.kind === 'character');
const words = (text: string): string[] => text.toLowerCase().match(/[a-z']+/g) ?? [];
const hits = (ws: readonly string[], list: ReadonlySet<string>): number => ws.reduce((n, w) => n + (list.has(w) ? 1 : 0), 0);
const any = (ws: readonly string[], list: ReadonlySet<string>): boolean => ws.some((w) => list.has(w));

function ageOf(ws: readonly string[]): VoiceAgeBand | undefined {
  if (any(ws, CHILD_NOUNS)) return 'child';
  if (any(ws, ELDER_WORDS)) return 'elder';
  if (any(ws, ADULT_NOUNS)) return 'adult';
  if (any(ws, YOUNG_WORDS)) return 'young';
  return undefined;
}
function genderOf(ws: readonly string[], nouns: boolean): VoiceGender | undefined {
  const m = (nouns ? hits(ws, MALE_NOUNS) : 0) + hits(ws, MALE_PRONOUNS);
  const f = (nouns ? hits(ws, FEMALE_NOUNS) : 0) + hits(ws, FEMALE_PRONOUNS);
  return m > 0 && f === 0 ? 'male' : f > 0 && m === 0 ? 'female' : undefined;
}

/** Profile of one entity from its label, descriptions and the sentences and actions that are unambiguously its own. */
export function characterVoiceProfile(analysis: StorybookAnalysis, entity: AnalysisEntity): CharacterVoiceProfile {
  const others = new Set(analysis.entities.filter((e) => e.slug !== entity.slug && canTalk(e)).map((e) => e.slug));
  const own = analysis.sentences.filter((s) => s.entitySlugs.includes(entity.slug) && !s.entitySlugs.some((x) => others.has(x)));
  const actions = analysis.sentences.flatMap((s) => s.actions).filter((a) => a.actorSlug === entity.slug);
  const labelWs = words(`${entity.label} ${entity.slug.replace(/[-_]/g, ' ')}`);
  const descWs = words(`${entity.visualDescription} ${entity.appearance?.text ?? ''}`);
  const sentenceWs = words(own.map((s) => s.text).join(' '));
  const actionWs = words(actions.map((a) => `${a.verb} ${a.description}`).join(' '));
  const body = [...descWs, ...sentenceWs, ...actionWs];

  const kind: VoiceKind =
    any(labelWs, CREATURE_WORDS) ? 'creature' :
    any(labelWs, HUMAN_WORDS) || any(descWs, HUMAN_WORDS) ? 'human' :
    entity.kind === 'object' ? 'object' :
    any(descWs, ANIMAL_BODY) || any(labelWs, YOUNG_WORDS) || any(descWs, YOUNG_WORDS) ? 'animal' :
    'creature';
  const ageBand = ageOf(labelWs) ?? ageOf(descWs) ?? ageOf(sentenceWs);
  // Nouns count only in the label (a description may name other characters); pronouns count in own text.
  const gender = genderOf(labelWs, true) ?? genderOf([...descWs, ...sentenceWs], false);

  const counts = new Map<VoiceTone, number>();
  for (const [tone, list] of TONES) {
    const n = hits([...labelWs, ...body], list);
    if (n > 0) counts.set(tone, n);
  }
  const authority = any(labelWs, AUTHORITY_NOUNS) || any(descWs, AUTHORITY_NOUNS);
  if (authority) counts.set('authoritative', 1);
  const order = [...TONES.map(([t]) => t), 'authoritative' as VoiceTone];
  const tone = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]))
    .slice(0, 3)
    .map(([t]) => t);

  const total = Math.max(1, analysis.sentences.length);
  const mine = entity.sentenceIds.length;
  const mostMentioned = analysis.entities.filter((e) => e.kind === 'character').every((e) => e.sentenceIds.length <= mine);
  const role: CharacterRole =
    authority ? 'authority' :
    any([...labelWs, ...descWs, ...actionWs], VILLAIN_WORDS) ? 'antagonist' :
    mine / total >= 0.5 ? 'protagonist' :
    any(labelWs, HELPER_NOUNS) || any(actionWs, HELPER_VERBS) ? 'helper' :
    mostMentioned ? 'protagonist' :
    'side';
  return { kind, ...(ageBand ? { ageBand } : {}), ...(gender ? { gender } : {}), tone, role };
}
