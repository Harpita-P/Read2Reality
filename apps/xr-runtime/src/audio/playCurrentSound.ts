import type { SceneDirector } from '../director/SceneDirector';
import type { PlayResult, SoundPlayer } from './SoundPlayer';

/**
 * Plays a sound by id, or the current sentence's first sound. Unlocks audio first (callers are a
 * user's own action) and reports `unavailable` when there is no sound to play.
 */
export async function playCurrentSound(
  director: Pick<SceneDirector, 'getSentence'>,
  player: Pick<SoundPlayer, 'play' | 'unlock'>,
  soundId?: string,
): Promise<PlayResult> {
  const id = soundId ?? director.getSentence()?.soundIds[0];
  if (id === undefined) return 'unavailable';
  await player.unlock();
  return player.play(id);
}
