// Touch-to-hear is part of story exploration only. While an assessed vocabulary activity is the active step
// (See & Speak, Placement, Listen & Identify, Word Building, Color & Paint, Spatial) it is off, so a name is
// never spoken as a hint or answer. The activity runner's view is `running` for every assessed step.
export type ActivityViewLike = 'idle' | 'reading-complete' | 'running' | 'page-complete';
export function touchToHearAllowed(view: ActivityViewLike | string, o: { discoveryOpen?: boolean; directorSuspended?: boolean } = {}): boolean {
  return view === 'idle' && !o.discoveryOpen && !o.directorSuspended;
}
