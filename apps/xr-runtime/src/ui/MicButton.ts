// MicButton: the "Read aloud" toggle beside the navigation row. Capture starts only when the child
// or parent pokes it. While audio is streaming it reads "Listening…" with a red dot.
import type { SpeechState } from '../speech/SpeechRecognizer';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { onInteraction } from '../systems/InteractionSystem';
import type { CanvasFactory } from './canvasLabel';
import type { PillOptions } from './glyphs';
import { NAV_BUTTON_HEIGHT, NAV_GAP, NAV_ROW_WIDTH } from './NavControls';
import { createPillButton, type PillButton } from './PillButton';

export const MIC_BUTTON_ID = 'wp-mic';
export const MIC_BUTTON_WIDTH = 0.29;

const FILL_OFF = '#5f86d9';
const FILL_ON = '#3f9a6a';
const INK = '#ffffff';

export interface MicButtonOptions {
  world: StageWorld;
  mount: Pick<StageRoot, 'childOptions' | 'attachChild'>;
  /** Local y of the row's centre (same as the nav row). */
  y: number;
  /** Called on every poke; the caller toggles the recognizer. */
  onToggle(): void;
  createCanvas?: CanvasFactory;
}

export interface MicButton {
  readonly button: PillButton;
  setState(state: SpeechState): void;
  /** Shows or hides (and disables) the button. */
  setVisible(visible: boolean): void;
  dispose(): void;
}

const faceFor = (state: SpeechState): PillOptions => {
  switch (state) {
    case 'listening':
      return { text: 'Listening…', glyph: 'mic', glyphSide: 'left', fill: FILL_ON, ink: INK, dot: '#ff3b30' };
    case 'connecting':
      return { text: 'Listening…', glyph: 'mic', glyphSide: 'left', fill: FILL_ON, ink: INK, dot: '#ffb020' };
    default:
      return { text: 'Read aloud', glyph: 'mic', glyphSide: 'left', fill: FILL_OFF, ink: INK };
  }
};

export function createMicButton(options: MicButtonOptions): MicButton {
  const button = createPillButton({
    world: options.world,
    mount: options.mount,
    id: MIC_BUTTON_ID,
    widthMeters: MIC_BUTTON_WIDTH,
    heightMeters: NAV_BUTTON_HEIGHT,
    face: faceFor('off'),
    createCanvas: options.createCanvas,
  });
  button.mesh.position.set(NAV_ROW_WIDTH / 2 + NAV_GAP + MIC_BUTTON_WIDTH / 2, options.y, 0.004);

  let shown: 'on' | 'connecting' | 'off' = 'off';
  const off = onInteraction((e) => {
    if (e.type === 'poke' && e.entityId === MIC_BUTTON_ID && button.visible) options.onToggle();
  });
  return {
    button,
    setVisible(visible) {
      button.setVisible(visible);
    },
    setState(state) {
      const next = state === 'listening' ? 'on' : state === 'connecting' ? 'connecting' : 'off';
      if (next === shown) return;
      shown = next;
      button.setFace(faceFor(state));
    },
    dispose() {
      off();
      button.dispose();
    },
  };
}
