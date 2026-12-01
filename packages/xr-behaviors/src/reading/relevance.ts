// Which entities of a sentence belong in Read & Explore, and which Listen button each sound gets.
// Pure functions over the compiled plan; the plan is never modified.
import type { SceneConfiguration, SoundRequirement } from '@wonderpages/shared';
import { findEntitySpan, type LabeledEntity } from './textSpans';

/** The slice of a compiled activity the filters read (all categories share these optional keys). */
interface ActivityRefs {
  grounding?: string;
  entitySlug?: string;
  subjectSlugs?: string[];
  referenceSlug?: string;
  distractorSlugs?: string[];
  optionSlugs?: string[];
  soundId?: string;
}

export type RelevanceInput = Pick<SceneConfiguration, 'text'> & {
  entities: readonly LabeledEntity[];
  activities: readonly unknown[];
};

const refs = (a: unknown): ActivityRefs => a as ActivityRefs;

/** Slugs an activity is about, as opposed to the extra choices it offers. */
function targetSlugs(a: ActivityRefs): string[] {
  return [a.entitySlug, ...(a.subjectSlugs ?? []), a.referenceSlug].filter((s): s is string => typeof s === 'string');
}

/**
 * Slugs to show in Read & Explore: every entity of the sentence except those that exist only to
 * serve an activity. An entity is hidden when the sentence text does not mention it AND either
 * it is only a distractor/option of an activity, or every activity naming it grounds it as
 * `related` (a different word than the sentence's). Entities the text does not mention but no
 * activity explains (e.g. a character referred to by a pronoun) stay visible. If the rule would
 * hide everything, nothing is hidden.
 */
export function relevantEntitySlugs(sentence: RelevanceInput): Set<string> {
  const all = sentence.entities.map((e) => e.slug);
  const mentioned = new Set(sentence.entities.filter((e) => findEntitySpan(sentence.text, e)).map((e) => e.slug));

  const distractor = new Set<string>();
  const sentenceGrounded = new Set<string>();
  const relatedOnly = new Set<string>();
  for (const raw of sentence.activities) {
    const a = refs(raw);
    const targets = targetSlugs(a);
    for (const s of a.distractorSlugs ?? []) distractor.add(s);
    for (const s of a.optionSlugs ?? []) if (!targets.includes(s)) distractor.add(s);
    for (const s of targets) {
      if (a.grounding === 'related') relatedOnly.add(s);
      else sentenceGrounded.add(s);
    }
  }

  const keep = new Set<string>();
  for (const slug of all) {
    if (mentioned.has(slug)) {
      keep.add(slug);
      continue;
    }
    const onlyDistractor = distractor.has(slug) && !sentenceGrounded.has(slug);
    const onlyRelated = relatedOnly.has(slug) && !sentenceGrounded.has(slug);
    if (!onlyDistractor && !onlyRelated) keep.add(slug);
  }
  return keep.size === 0 ? new Set(all) : keep;
}

export interface SoundAssociation {
  soundId: string;
  /** The shown entity the sound belongs to. */
  entitySlug: string;
}

export interface SoundAssociationInput {
  sentenceId: string;
  /** Sentence text and entity labels, used only for the word fallback. */
  text: string;
  /** Entities currently shown (after the relevance filter). */
  shownEntities: readonly LabeledEntity[];
  soundRequirements: readonly SoundRequirement[];
  /** Compiled activities of the sentence; a sound-association activity also links sound to entity. */
  activities: readonly unknown[];
  /** Sound ids that have a file (the sound manifest's keys). Others are skipped. */
  availableSoundIds: readonly string[];
}

/**
 * One Listen target per available sound that the plan ties to this sentence and to a shown
 * entity. The link is, in order: the requirement's `entitySlug`, a sound-association activity of
 * the sentence naming the sound, then an entity whose label matches the requirement's `word`.
 */
export function associateSounds(input: SoundAssociationInput): SoundAssociation[] {
  const shown = new Set(input.shownEntities.map((e) => e.slug));
  const available = new Set(input.availableSoundIds);
  const out: SoundAssociation[] = [];
  const seen = new Set<string>();

  for (const req of input.soundRequirements) {
    if (!req.sentenceIds.includes(input.sentenceId) || !available.has(req.soundId) || seen.has(req.soundId)) continue;
    let slug: string | undefined = shown.has(req.entitySlug) ? req.entitySlug : undefined;
    if (!slug) {
      const viaActivity = input.activities.map(refs).find((a) => a.soundId === req.soundId && a.entitySlug && shown.has(a.entitySlug));
      slug = viaActivity?.entitySlug;
    }
    if (!slug && req.word) {
      const word = req.word;
      slug = input.shownEntities.find((e) => findEntitySpan(word, e))?.slug;
    }
    if (!slug) continue;
    seen.add(req.soundId);
    out.push({ soundId: req.soundId, entitySlug: slug });
  }
  return out;
}
