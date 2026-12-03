import { describe, expect, it } from 'vitest';
import type { ExperiencePackage } from '@wonderpages/shared';
import type { ActiveVoices } from '@wonderpages/xr-behaviors';
import type { InteractionEvent } from '../systems/InteractionSystem';
import { createTouchToHear, NAME_SPEAK_ID, pronunciationSoundId, pronunciationsAsSounds } from './TouchToHear';
function harness() {
  let end: (e: InteractionEvent) => void = () => {};
  const played: string[] = [];
  const stops = { n: 0 };
  let playing = false;
  let time = 0;
  const state = { enabled: true, voices: {} as ActiveVoices, slugs: { 'hen-1': 'hen', 'calf-1': 'calf' } as Record<string, string> };
  const pkg = { pronunciations: { hen: { word: 'hen', url: 'pronunciations/hen.mp3', durationSeconds: 0.7, sha256: 'x', bytes: 1 }, calf: { word: 'calf', url: 'pronunciations/calf.mp3', durationSeconds: 0.7, sha256: 'x', bytes: 1 } } } as unknown as ExperiencePackage;
  const player = {
    load: () => {},
    play: async (id: string) => {
      played.push(id);
      playing = true;
      return 'playing' as const;
    },
    stop: () => {
      stops.n++;
      playing = false;
    },
    isPlaying: () => playing,
  };
  const t = createTouchToHear({
    player,
    getPackage: () => pkg,
    slugOf: (id) => state.slugs[id],
    enabled: () => state.enabled,
    activeVoices: () => state.voices,
    now: () => time,
    subscribeEnd: (l) => ((end = l), () => {}),
  });
  return { t, state, played, stops, speak: (id: string) => t.speak(id), end: (e: InteractionEvent) => end(e), at: (ms: number) => (time = ms), isPlaying: () => playing };
}
const poke = (entityId: string = NAME_SPEAK_ID): InteractionEvent => ({ entityId, type: 'poke' });
describe('TouchToHear', () => {
  it('maps pronunciations to sound-manifest entries', () => {
    expect(Object.keys(pronunciationsAsSounds({ pronunciations: { hen: { word: 'hen', url: 'pronunciations/hen.mp3', durationSeconds: 1, sha256: 'x', bytes: 2 } } }))).toEqual([pronunciationSoundId('hen')]);
    expect(pronunciationsAsSounds(undefined)).toEqual({});
  });
  it('plays on a panel poke, not on continuous contact, and replays after leaving and the cooldown', () => {
    const h = harness();
    h.speak('hen-1');
    h.speak('hen-1');
    expect(h.played).toEqual(['pron:hen']);
    h.at(500);
    h.end(poke());
    h.at(700);
    h.speak('hen-1'); // inside the cooldown
    expect(h.played).toHaveLength(1);
    h.end(poke());
    h.at(3000);
    h.speak('hen-1');
    expect(h.played).toHaveLength(2);
  });
  it('touching or grabbing the entity itself plays nothing', () => {
    const h = harness();
    h.end({ entityId: 'hen-1', type: 'poke' });
    h.end({ entityId: 'hen-1', type: 'grab' });
    expect(h.played).toHaveLength(0);
  });
  it('a different entity replaces the previous pronunciation (single voice)', () => {
    const h = harness();
    h.speak('hen-1');
    h.end(poke());
    h.at(2000);
    const stopsBefore = h.stops.n;
    h.speak('calf-1');
    expect(h.stops.n).toBeGreaterThan(stopsBefore);
    expect(h.played).toEqual(['pron:hen', 'pron:calf']);
  });
  it('stays silent while another voice is active or an assessed activity runs, and does not use up the poke', () => {
    const h = harness();
    h.state.voices = { narration: true };
    h.speak('hen-1');
    h.end(poke());
    h.state.voices = {};
    h.state.enabled = false;
    h.at(2000);
    h.speak('hen-1');
    h.end(poke());
    expect(h.played).toHaveLength(0);
    expect(h.t.canSpeak('hen-1')).toBe(false);
    h.state.enabled = true;
    expect(h.t.canSpeak('hen-1')).toBe(true);
    h.at(4000);
    h.speak('hen-1');
    expect(h.played).toEqual(['pron:hen']);
    expect(h.t.speaking('hen-1')).toBe(true);
    expect(h.t.speaking('calf-1')).toBe(false);
  });
  it('stops a playing pronunciation when narration, conversation, a sound or listening starts, or activities begin', () => {
    for (const change of [() => ({ narration: true }), () => ({ conversation: true }), () => ({ sound: true }), () => ({ recognition: true })] as const) {
      const h = harness();
      h.speak('hen-1');
      h.t.update();
      expect(h.isPlaying()).toBe(true);
      h.state.voices = change();
      h.t.update();
      expect(h.isPlaying()).toBe(false);
    }
    const h = harness();
    h.speak('hen-1');
    h.state.enabled = false;
    h.t.update();
    expect(h.isPlaying()).toBe(false);
  });
  it('ignores entities without a clip (no speaker button)', () => {
    const h = harness();
    h.state.slugs['pig-1'] = 'pig';
    h.speak('pig-1');
    h.speak('unknown');
    expect(h.played).toHaveLength(0);
    expect(h.t.canSpeak('pig-1')).toBe(false);
  });
});
