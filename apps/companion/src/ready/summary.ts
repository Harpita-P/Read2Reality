// Pure mapping from a resolved ExperiencePackage to what the Ready screen shows. No I/O.
import type { ActivityCategory, ExperiencePackage } from '@wonderpages/shared';

export const ACTIVITY_LABELS: Record<ActivityCategory, string> = {
  'see-and-speak': 'See & Speak',
  'spatial-placement': 'Place & Group',
  'sound-association': 'Listen & Identify',
  'word-building': '3D Word Building',
  'color-and-paint': 'Color & Paint',
};

export interface PreviewRef {
  /** Logical path for /api/previews/sign, e.g. `experiences/<book>/<page>/assets/<file>`. */
  path: string;
  bytes?: number;
}
export interface EntityCard {
  slug: string;
  label: string;
  count: number;
  model?: PreviewRef;
  sound?: PreviewRef;
  /** Persona details when conversations are on for this page. */
  persona?: { name?: string; greeting: string; voice: string; greetingAudio?: PreviewRef; enabled: boolean };
}
export interface ReadySummary {
  sentences: string[];
  characters: EntityCard[];
  objects: EntityCard[];
  vocabulary: string[];
  activities: { category: ActivityCategory; label: string; count: number }[];
  discoveries: { count: number; facts: number; words: string[] };
  narration: { available: boolean; sentences: number; seconds: number; sample?: PreviewRef };
  conversations: { available: boolean; characters: number };
  features: { narration: boolean; discoveries: boolean; activities: boolean; conversations: boolean };
}

/** `/api/experiences/<b>/<p>/files/<dir>/<file>` -> logical path for signing. Anything else yields undefined. */
export function logicalPath(url: string, bookId: string, pageId: string): string | undefined {
  const m = /\/files\/(assets|sounds|narration|characters)\/([A-Za-z0-9._-]+)$/.exec(url);
  return m ? `experiences/${bookId}/${pageId}/${m[1]}/${m[2]}` : undefined;
}

export function summarize(pkg: ExperiencePackage): ReadySummary {
  const { bookId, pageId, plan } = pkg;
  const ref = (url: string | undefined, bytes?: number): PreviewRef | undefined => {
    if (!url) return undefined;
    const path = logicalPath(url, bookId, pageId);
    return path ? { path, ...(bytes !== undefined ? { bytes } : {}) } : undefined;
  };

  // Unique story entities across sentences, in order of first appearance.
  const entities = new Map<string, { label: string; count: number }>();
  for (const s of plan.sentences) {
    for (const e of s.entities) {
      const prev = entities.get(e.slug);
      entities.set(e.slug, { label: e.label, count: Math.max(prev?.count ?? 0, e.instanceCount) });
    }
  }
  const assetFor = (slug: string): PreviewRef | undefined => {
    const req = plan.assetRequirements.find((r) => r.entitySlugs.includes(slug));
    const entry = req ? pkg.assets[req.assetId] : undefined;
    return ref(entry?.url, entry?.bytes);
  };
  const soundFor = (slug: string): PreviewRef | undefined => {
    const req = plan.soundRequirements.find((r) => r.entitySlug === slug);
    const entry = req ? pkg.sounds[req.soundId] : undefined;
    return ref(entry?.url, entry?.bytes);
  };

  // The plan does not keep an entity's kind, so characters are the entities with a persona or a proper name.
  const personaBySlug = new Map((pkg.characters ?? []).map((c) => [c.persona.entityRef, c]));
  const properNames = new Set(plan.sentences.flatMap((s) => s.entities.filter((e) => e.properName).map((e) => e.slug)));
  const characters: EntityCard[] = [];
  const objects: EntityCard[] = [];
  for (const [slug, e] of entities) {
    const persona = personaBySlug.get(slug);
    const card: EntityCard = { slug, label: e.label, count: e.count };
    const model = assetFor(slug);
    const sound = soundFor(slug);
    if (model) card.model = model;
    if (sound) card.sound = sound;
    if (persona) {
      const audio = ref(persona.greeting.audioPath);
      card.persona = {
        ...(persona.persona.name ? { name: persona.persona.name } : {}),
        greeting: persona.persona.greeting,
        voice: persona.persona.voice.description,
        ...(audio ? { greetingAudio: audio } : {}),
        enabled: persona.enabled,
      };
    }
    (persona || properNames.has(slug) ? characters : objects).push(card);
  }

  // Activities and vocabulary.
  const counts = new Map<ActivityCategory, number>();
  const vocab = new Set<string>();
  for (const s of plan.sentences) {
    for (const a of s.activities) {
      counts.set(a.category, (counts.get(a.category) ?? 0) + 1);
      if (a.category === 'see-and-speak') vocab.add(a.word);
      if (a.category === 'word-building') vocab.add(a.letterSequence.letters.toLowerCase());
    }
  }
  const discoveries = plan.discoveries ?? [];
  for (const d of discoveries) vocab.add(d.word);
  const activities = (Object.keys(ACTIVITY_LABELS) as ActivityCategory[])
    .filter((c) => counts.has(c))
    .map((category) => ({ category, label: ACTIVITY_LABELS[category], count: counts.get(category)! }));

  const nar = Object.values(pkg.narration ?? {});
  const narrationSample = pkg.narration && plan.sentences[0] ? ref(pkg.narration[plan.sentences[0].sentenceId]?.url) : undefined;
  const charCount = (pkg.characters ?? []).filter((c) => c.enabled).length;
  return {
    sentences: plan.sentences.map((s) => s.text),
    characters,
    objects,
    vocabulary: [...vocab],
    activities,
    discoveries: { count: discoveries.length, facts: discoveries.reduce((n, d) => n + d.facts.length, 0), words: discoveries.map((d) => d.word) },
    narration: {
      available: nar.length > 0,
      sentences: nar.length,
      seconds: Math.round(nar.reduce((n, e) => n + e.durationSeconds, 0)),
      ...(narrationSample ? { sample: narrationSample } : {}),
    },
    conversations: { available: charCount > 0, characters: charCount },
    features: {
      narration: nar.length > 0,
      discoveries: discoveries.length > 0,
      activities: activities.length > 0,
      conversations: charCount > 0,
    },
  };
}
