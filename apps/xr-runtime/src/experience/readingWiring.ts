// Read & Explore wiring: connects the director's sentence events to the sentence panel, the word
// highlights and the Listen buttons. All decisions (which word, which sound) come from the pure
// functions in xr-behaviors; this file only subscribes and forwards.
import type { ExperiencePackage } from '@wonderpages/shared';
import { associateSounds, mapEntitySpans, type TextSpan } from '@wonderpages/xr-behaviors';
import type { Object3D } from 'three';
import type { SceneDirector } from '../director/SceneDirector';
import { onInteraction, onInteractionEnd, type InteractionEvent } from '../systems/InteractionSystem';
import type { ListenButtons } from '../ui/ListenButtons';
import type { SentencePanel } from '../ui/SentencePanel';

type Unsubscribe = () => void;
type Subscribe = (listener: (event: InteractionEvent) => void) => Unsubscribe;

export interface ReadingWiringOptions {
  director: Pick<SceneDirector, 'on' | 'getState'>;
  panel: Pick<SentencePanel, 'setSentence' | 'highlight' | 'clearHighlight'>;
  listen: Pick<ListenButtons, 'show' | 'clear'>;
  /** The root object of a shown instance, by instance id. */
  getInstanceObject(instanceId: string): Object3D | undefined;
  /** The loaded package; undefined until it has loaded. */
  getPackage(): ExperiencePackage | undefined;
  /** Default: the InteractionSystem streams. */
  onStart?: Subscribe;
  onEnd?: Subscribe;
}

/** Returns an unsubscribe function that removes every listener it added. */
export function wireReading(options: ReadingWiringOptions): Unsubscribe {
  const { director, panel, listen } = options;
  /** Instance id -> the range of the sentence text that names it. */
  const spanByInstance = new Map<string, TextSpan>();

  const keyOf = (e: InteractionEvent): string => `${e.type}:${e.entityId}`;

  const offReady = director.on('sentence-ready', (state) => {
    spanByInstance.clear();
    const text = state.text ?? '';
    const spans = mapEntitySpans(text, state.entities);
    for (const entity of state.entities) {
      const span = spans.get(entity.slug);
      if (span) for (const id of entity.instanceIds) spanByInstance.set(id, span);
    }
    panel.setSentence(state.text === undefined ? undefined : { text: state.text, index: state.index, count: state.count });

    // Listen buttons: tie each of the sentence's sounds to a shown entity.
    const pkg = options.getPackage();
    const sentence = pkg?.plan.sentences.find((s) => s.sentenceId === state.sentenceId);
    if (!pkg || !sentence) return listen.clear();
    const targets = associateSounds({
      sentenceId: sentence.sentenceId,
      text: sentence.text,
      shownEntities: state.entities,
      soundRequirements: pkg.plan.soundRequirements,
      activities: sentence.activities,
      availableSoundIds: Object.keys(pkg.sounds ?? {}),
    }).flatMap((a) => {
      const id = state.entities.find((e) => e.slug === a.entitySlug)?.instanceIds[0]; // first instance
      const object = id === undefined ? undefined : options.getInstanceObject(id);
      return object ? [{ soundId: a.soundId, object }] : [];
    });
    listen.show(targets);
  });

  // The button belongs to the sentence that is leaving.
  const offWill = director.on('sentence-will-change', () => listen.clear());
  // Activities took over the stage: the Read & Explore instances are gone.
  const offSuspended = director.on('suspended', () => {
    spanByInstance.clear();
    listen.clear();
  });

  const offStart = (options.onStart ?? onInteraction)((e) => {
    const span = spanByInstance.get(e.entityId);
    if (span) panel.highlight(span, 'interaction', keyOf(e));
  });
  const offEnd = (options.onEnd ?? onInteractionEnd)((e) => {
    panel.clearHighlight('interaction', keyOf(e));
  });

  return () => {
    offReady();
    offWill();
    offSuspended();
    offStart();
    offEnd();
    spanByInstance.clear();
  };
}
