// Provider interfaces used by the generation steps. Implementations: meshyMcp.ts, elevenLabs.ts;
// tests use fakes. A ProviderError's `definite` flag says whether the provider certainly did not
// accept the request (safe to count as a plain failure) or the outcome is unknown.
export class ProviderError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly definite: boolean,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface MeshyTaskStatus {
  status: 'PENDING' | 'IN_PROGRESS' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'EXPIRED' | string;
  consumedCredits?: number;
}

export interface MeshyProvider {
  balance(): Promise<number>;
  /** Paid (preview). Returns the provider task id. */
  createPreview(prompt: string, aiModel: string): Promise<string>;
  /** Paid (texture refine of a succeeded preview). Returns the provider task id. */
  refine(previewTaskId: string): Promise<string>;
  /** Free. Waits up to `waitSeconds` for a terminal status. */
  status(taskId: string, waitSeconds: number): Promise<MeshyTaskStatus>;
  /** Free. Downloads the GLB of a succeeded task to `absPath`. */
  downloadGlb(taskId: string, absPath: string): Promise<void>;
  close(): Promise<void>;
}

export interface SoundProvider {
  /** Paid. Returns the audio bytes and any cost headers the provider reported. */
  generate(prompt: string, durationSeconds: number): Promise<{ audio: Uint8Array; format: 'mp3' | 'wav'; reported: Record<string, number> }>;
}
