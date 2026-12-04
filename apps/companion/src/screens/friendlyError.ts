// Short, parent-friendly messages for the Input screen. Technical detail is logged by the caller, never shown.
export interface FriendlyError { title: string; body: string; canRetry: boolean; suggestText: boolean }
/** Duck-typed on ApiError (`kind`, `status`) so this stays free of browser-only imports. */
export function friendlyError(e: unknown): FriendlyError {
  const { kind, status } = (typeof e === 'object' && e ? e : {}) as { kind?: string; status?: number };
  if (kind === 'unavailable') return { title: "Photo reading isn't available right now", body: 'You can type your story instead.', canRetry: false, suggestText: true };
  if (kind === 'rejected') return { title: "We couldn't read that page", body: 'Try a clearer photo, or type the story instead.', canRetry: true, suggestText: true };
  if (status === 413) return { title: 'That photo is too large', body: 'Please try another photo.', canRetry: false, suggestText: false };
  if (kind === 'network') return { title: "We can't connect right now", body: 'Check your connection and try again.', canRetry: true, suggestText: false };
  return { title: 'Something went wrong', body: 'Please try again.', canRetry: true, suggestText: typeof status === 'number' && status >= 500 };
}
