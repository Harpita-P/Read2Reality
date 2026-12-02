// TalkUi: the spatial UI of Talk to Me inside the Discovery_View.
//
//   Talk pill   idle: "Talk to Me"; listening: "Ask" with a pulsing red dot; otherwise dimmed.
//   Cancel pill under it while a turn is active.
//   Question panel (left): partials while listening, the question and "Thinking..." while thinking,
//                          and the friendly message after an error, timeout, cancel or empty question.
//   Speech bubble (above the character): the greeting or answer, with the spoken word lit.
//   Badge       "Talking on": the parent enabled conversations for this page.
//
// It only reads `controller.snapshot` and redraws when the snapshot version, the dot, the thinking
// dots or the lit word change. No allocations per frame otherwise.
import { Mesh, MeshBasicMaterial, PlaneGeometry, Vector3 } from 'three';
import { currentWordIndex } from '../narration/timeline';
import type { StageRoot, StageWorld } from '../stage/StageRoot';
import { onInteraction, type InteractionEvent } from '../systems/InteractionSystem';
import { createCanvasLabel, defaultCanvasFactory, type CanvasFactory, type CanvasLabel } from '../ui/canvasLabel';
import type { PillOptions } from '../ui/glyphs';
import { createPillButton, type PillButton } from '../ui/PillButton';
import type { ConversationController } from './ConversationController';
import { BADGE_HEIGHT, BADGE_WIDTH, CANCEL_HEIGHT, CANCEL_WIDTH, TALK_HEIGHT, TALK_WIDTH, type TalkLayout } from './talkLayout';
import { BUBBLE_PX, drawBadge, drawBubble, drawQuestionPanel, TALK_PPM } from './talkDraw';

export const TALK_ID = 'wp-talk';
export const TALK_CANCEL_ID = 'wp-talk-cancel';
const QUESTION_PX = { width: 648, height: 234 };
const BADGE_PPM = 1900;
const DOT_PERIOD_S = 0.45;
/** The lit word runs this far ahead of the audio clock to cover output latency. */
const HIGHLIGHT_LEAD_S = 0.06;
const FADE_PER_S = 7;

const FILL_TALK = '#e07a5f';
const FILL_ASK = '#2f9e6e';
const FILL_CANCEL = '#7b8394';
const INK = '#ffffff';

export interface TalkUiDeps {
  world: StageWorld;
  stageRoot: Pick<StageRoot, 'group' | 'childOptions' | 'attachChild'>;
  controller: ConversationController;
  characterId: string;
  layout: TalkLayout;
  eyeHeight: number;
  reducedMotion?: boolean;
  createCanvas?: CanvasFactory;
  subscribe?: (listener: (event: InteractionEvent) => void) => () => void;
}

export interface TalkUi {
  /** True while the character greets or speaks (the view bobs the model). */
  readonly speaking: boolean;
  update(deltaSeconds: number): void;
  /** True when a stage-local point is within poke range of a Talk or Cancel pill (swipe exclusion). */
  nearPokeable(point: Vector3): boolean;
  dispose(): void;
}

interface Panel {
  mesh: Mesh;
  label: CanvasLabel;
  material: MeshBasicMaterial;
  geometry: PlaneGeometry;
  /** Fade state 0..1 and where it is heading. */
  alpha: number;
  target: number;
}

export function createTalkUi(deps: TalkUiDeps): TalkUi {
  const { controller, layout, stageRoot } = deps;
  const snap = controller.snapshot;
  const createCanvas = deps.createCanvas ?? defaultCanvasFactory;
  const subscribe = deps.subscribe ?? onInteraction;
  const reduced = deps.reducedMotion ?? false;
  const tilt = (y: number, z: number): number => Math.atan2(y - deps.eyeHeight, -z);
  const face = (mesh: Mesh, at: { x: number; y: number; z: number }): void => {
    mesh.position.set(at.x, at.y, at.z);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.set(tilt(at.y, at.z), -Math.atan2(at.x, -at.z), 0);
  };

  // --- Pills ---------------------------------------------------------------------------------------
  const talk: PillButton = createPillButton({
    world: deps.world,
    mount: stageRoot,
    id: TALK_ID,
    widthMeters: TALK_WIDTH,
    heightMeters: TALK_HEIGHT,
    face: { text: 'Talk to Me', glyph: 'chat', glyphSide: 'left', fill: FILL_TALK, ink: INK },
    createCanvas: deps.createCanvas,
  });
  face(talk.mesh, layout.talk);
  const cancel: PillButton = createPillButton({
    world: deps.world,
    mount: stageRoot,
    id: TALK_CANCEL_ID,
    widthMeters: CANCEL_WIDTH,
    heightMeters: CANCEL_HEIGHT,
    face: { text: 'Cancel', glyph: 'close', glyphSide: 'left', fill: FILL_CANCEL, ink: INK },
    createCanvas: deps.createCanvas,
  });
  face(cancel.mesh, layout.cancel);
  cancel.setVisible(false);

  // --- Panels (question, bubble, badge) ---------------------------------------------------------------
  const panels: Panel[] = [];
  const makePanel = (name: string, wPx: number, hPx: number, ppm: number, renderOrder: number): Panel => {
    const label = createCanvasLabel(wPx, hPx, createCanvas);
    const geometry = new PlaneGeometry(wPx / ppm, hPx / ppm);
    const material = new MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
      ...(label.texture ? { map: label.texture } : { color: 0xfffbf3 }),
    });
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.renderOrder = renderOrder;
    mesh.visible = false;
    mesh.raycast = () => {}; // never a pointer target
    stageRoot.group.add(mesh);
    const panel: Panel = { mesh, label, material, geometry, alpha: 0, target: 0 };
    panels.push(panel);
    return panel;
  };
  const question = makePanel('wonderpages-talk-question', QUESTION_PX.width, QUESTION_PX.height, TALK_PPM, 4);
  face(question.mesh, layout.question);
  const bubble = makePanel('wonderpages-talk-bubble', BUBBLE_PX.width, BUBBLE_PX.height, TALK_PPM, 5);
  // The bubble's tail tip is the bottom centre of its plane.
  const bubbleCentre = { x: layout.bubbleBottom.x, y: layout.bubbleBottom.y + BUBBLE_PX.height / TALK_PPM / 2, z: layout.bubbleBottom.z };
  face(bubble.mesh, bubbleCentre);
  const badge = makePanel('wonderpages-talk-badge', Math.round(BADGE_WIDTH * BADGE_PPM), Math.round(BADGE_HEIGHT * BADGE_PPM), BADGE_PPM, 3);
  face(badge.mesh, layout.badge);
  badge.label.redraw((ctx, w, h) => drawBadge(ctx, w, h));
  badge.target = 0.9;

  // --- State -> look ---------------------------------------------------------------------------------
  let drawnVersion = -1;
  let t = 0;
  let dotOn = true;
  let dotClock = 0;
  let dots = 0;
  let dotsClock = 0;
  let litWord = -2;
  let litKey = '';
  let disposed = false;

  const talkFace = (): PillOptions => {
    switch (snap.state) {
      case 'idle':
        return { text: 'Talk to Me', glyph: 'chat', glyphSide: 'left', fill: FILL_TALK, ink: INK };
      case 'listening':
        return { text: 'Ask', glyph: 'mic', glyphSide: 'left', fill: FILL_ASK, ink: INK, dot: dotOn ? '#ff4d4d' : '#ffb3b3' };
      case 'greeting':
      case 'speaking':
        return { text: 'Talking…', glyph: 'speaker', glyphSide: 'left', fill: FILL_TALK, ink: INK, alpha: 0.5 };
      case 'thinking':
        return { text: 'Thinking…', glyph: 'chat', glyphSide: 'left', fill: FILL_TALK, ink: INK, alpha: 0.5 };
      default:
        return { text: 'Talk to Me', glyph: 'chat', glyphSide: 'left', fill: FILL_TALK, ink: INK, alpha: 0.5 };
    }
  };

  const drawQuestion = (): void => {
    let header = '';
    let body = '';
    let muted = false;
    if (snap.state === 'listening') {
      header = "I'm listening";
      body = snap.liveText || 'Ask me anything!';
      muted = snap.liveText === '';
    } else if (snap.state === 'thinking') {
      header = `Thinking${'.'.repeat(dots)}`;
      body = snap.question;
    } else if (snap.message) {
      body = snap.message;
    }
    question.target = body ? 1 : 0;
    if (!body) return;
    question.label.redraw((ctx, w, h) => drawQuestionPanel(ctx, w, h, { header, body, muted }));
  };

  const drawBubbleNow = (): void => {
    const showing = (snap.state === 'greeting' || snap.state === 'speaking') && snap.bubbleText !== '';
    bubble.target = showing ? 1 : 0;
    if (!showing) {
      litWord = -2;
      litKey = '';
      return;
    }
    const w = litWord >= 0 ? snap.bubbleWords[litWord] : undefined;
    const highlight = w ? { start: w.charStart, end: w.charEnd } : undefined;
    litKey = snap.bubbleText;
    bubble.label.redraw((ctx, cw, ch) => drawBubble(ctx, cw, ch, snap.bubbleText, highlight));
  };

  const applyAll = (): void => {
    talk.setFace(talkFace());
    const active = snap.state === 'greeting' || snap.state === 'listening' || snap.state === 'thinking' || snap.state === 'speaking';
    cancel.setVisible(active);
    drawQuestion();
    litWord = -2;
    drawBubbleNow();
    if (snap.state !== 'listening') talk.mesh.scale.setScalar(1);
  };

  // --- Input -----------------------------------------------------------------------------------------
  const off = subscribe((e) => {
    if (disposed || e.type !== 'poke') return;
    if (e.entityId === TALK_ID) {
      if (snap.state === 'idle') void controller.talk(deps.characterId);
      else if (snap.state === 'listening') void controller.ask();
    } else if (e.entityId === TALK_CANCEL_ID) {
      controller.cancel('user');
    }
  });

  const pokeRange = TALK_WIDTH / 2 + 0.06;
  const near = (p: { x: number; y: number; z: number }, pt: Vector3): boolean => {
    const dx = pt.x - p.x;
    const dy = pt.y - p.y;
    const dz = pt.z - p.z;
    return dx * dx + dy * dy + dz * dz < pokeRange * pokeRange;
  };

  return {
    get speaking() {
      return snap.state === 'greeting' || snap.state === 'speaking';
    },
    nearPokeable(pt) {
      return near(layout.talk, pt) || (cancel.visible && near(layout.cancel, pt));
    },
    update(dt) {
      if (disposed) return;
      const step = Math.max(0, dt);
      t += step;
      if (snap.version !== drawnVersion) {
        drawnVersion = snap.version;
        dots = 0;
        applyAll();
      }
      if (snap.state === 'listening') {
        dotClock += step;
        if (dotClock >= DOT_PERIOD_S) {
          dotClock = 0;
          dotOn = !dotOn;
          talk.setFace(talkFace());
        }
        if (!reduced) talk.mesh.scale.setScalar(1 + 0.035 * Math.sin(t * Math.PI * 2 * 1.4));
      } else if (snap.state === 'thinking') {
        dotsClock += step;
        if (dotsClock >= DOT_PERIOD_S) {
          dotsClock = 0;
          dots = (dots + 1) % 4;
          drawQuestion();
        }
      } else if ((snap.state === 'greeting' || snap.state === 'speaking') && snap.bubbleWords.length > 0) {
        const time = controller.playbackTime();
        const idx = time < 0 ? -1 : currentWordIndex(snap.bubbleWords, time + HIGHLIGHT_LEAD_S);
        if (idx !== litWord || litKey !== snap.bubbleText) {
          litWord = idx;
          drawBubbleNow();
        }
      }
      // Fade panels toward their target (instant in reduced motion).
      for (const p of panels) {
        const goal = p.target;
        if (p.alpha !== goal) {
          const d = goal - p.alpha;
          p.alpha = reduced || Math.abs(d) < 0.02 ? goal : p.alpha + d * Math.min(1, step * FADE_PER_S);
          p.material.opacity = p.alpha;
          p.mesh.visible = p.alpha > 0.01;
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      off();
      talk.dispose();
      cancel.dispose();
      for (const p of panels.splice(0)) {
        p.mesh.removeFromParent();
        p.geometry.dispose();
        p.material.dispose();
        p.label.dispose();
      }
    },
  };
}
