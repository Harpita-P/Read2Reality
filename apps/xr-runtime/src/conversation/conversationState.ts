// Pure state table of the Talk to Me conversation. The controller only moves along these edges.
export type ConversationState = 'idle' | 'greeting' | 'listening' | 'thinking' | 'speaking' | 'cancelled' | 'error' | 'timeout';

export const CONVERSATION_TRANSITIONS: Readonly<Record<ConversationState, readonly ConversationState[]>> = {
  idle: ['greeting', 'listening'],
  greeting: ['listening', 'idle', 'cancelled', 'error'],
  listening: ['thinking', 'idle', 'cancelled', 'error', 'timeout'],
  thinking: ['speaking', 'idle', 'cancelled', 'error'],
  speaking: ['idle', 'cancelled', 'error'],
  cancelled: ['idle'],
  error: ['idle'],
  timeout: ['idle'],
};

export const canTransition = (from: ConversationState, to: ConversationState): boolean =>
  CONVERSATION_TRANSITIONS[from].includes(to);

/** States in which the character or the microphone is active (the Talk pill is not offered). */
export const isBusy = (s: ConversationState): boolean => s !== 'idle';

export const FRIENDLY = {
  error: "Let's try again later!",
  disabled: "Talking isn't turned on for this story. Ask a grown-up.",
  unknownCharacter: "I can't chat with this one right now.",
  emptyQuestion: 'Ask me a question!',
  busy: 'One moment, then try again!',
  timeout: 'Tap Talk to Me when you are ready!',
  empty: "I didn't hear a question. Try again!",
  cancelled: 'No problem!',
} as const;
